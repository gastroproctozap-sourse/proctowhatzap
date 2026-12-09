import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { attend, attendanceDependencies } from "../../src/lib/llm/attend";
import type { SavedConversation, SavedMessage } from "../../src/lib/supabase/conversations";
import { generateClinicReply } from "../../src/lib/llm/service";
import { coordinateResponse, type ResponseDependencies } from "../../src/modules/whatsapp/ai/coordinator";
import { ResponseJournal } from "../../src/modules/whatsapp/ai/journal";
import { handleBotCommand, commandData } from "../../src/modules/whatsapp/bot/command-handler";
import { handleAutoReply, autoReplyData } from "../../src/modules/whatsapp/store/autoreply";
import type { WASocket, WAMessage } from "@whiskeysockets/baileys";

test("shared attendance through simulated WhatsApp",async t=>{
  const original={...process.env};t.after(()=>{process.env=original;});
  process.env.AUTH_SECRET="simulated-auth-secret";process.env.LLM_ENABLED="true";process.env.LLM_PROVIDER="openai";process.env.LLM_MODEL="test-model";process.env.OPENAI_API_KEY="test-key-not-real";
  const conversations=new Map<string,{owner:string;conversation:SavedConversation;messages:SavedMessage[]}>();
  const lookups:unknown[]=[];const queries:string[]=[];const providerBodies:string[]=[];let agendaCalls=0;
  const deps:typeof attendanceDependencies={
    ...attendanceDependencies,clinicId:()=>"demo-fixture",
    getConversation:async(owner,id)=>{const value=conversations.get(id);if(value && value.owner!==owner)throw new Error("NOT_FOUND");return value || {conversation:null,messages:[]};},
    commitTurn:async(owner:string,id:string,requestId:string,version:number,question:string,answer:string,sources:any[])=>{
      let value=conversations.get(id);if(!value){value={owner,conversation:{id,title:"fixture",version:0,updated_at:"test"},messages:[]};conversations.set(id,value);}
      if(value.owner!==owner || value.conversation.version!==version)throw new Error("CONFLICT");
      const common={request_id:requestId,created_at:"test"};
      value.messages.push({...common,role:"user" as const,content:question,position:version*2,sources:[]},{...common,role:"assistant" as const,content:answer,position:version*2+1,sources});value.conversation.version++;
      return {conversationId:id,message:{role:"assistant" as const,content:answer},sources};
    },lookup:async input=>{lookups.push(input);return {outcome:"candidate"};},
    availability:async()=>{agendaCalls++;return {slots:[{professional:"Profissional Demo",service:"Consulta Demo",startsAt:"2027-01-05T10:00:00-03:00",status:"AVAILABLE"}]};},
    clinicQuery:async(payload:any)=>{
      if(payload.action==='medicosPorEspecialidade')return[{nome:'Dra. Amanda Lobato'}];
      if(payload.action==='slotsPorEspecialidade')return{slots:[{profissional:'Dra. Amanda Lobato',startsAt:'2027-01-05T10:00:00-03:00',status:'AVAILABLE'}]};
      return{slots:[],professionals:[]};
    },
    retrieveKnowledge:async question=>{queries.push(question);return [{document_id:"approved-fixture",version:2,title:"Preparo de exame",source:"Manual aprovado",content:"Antes do exame, siga o preparo informado pela clínica.",similarity:0.9}];},
    generateClinicReply:async(messages,_fetcher,sources,relevance)=>generateClinicReply(messages,async(_url,init)=>{providerBodies.push(String(init?.body));return Response.json({status:"completed",output:[{type:"message",role:"assistant",content:[{type:"output_text",text:"Antes do exame, siga o preparo informado pela clínica [1]."}]}]});},sources,relevance),
  };
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"whatzap-shared-"));
  t.after(async()=>{for(const name of await fs.readdir(root))await fs.unlink(path.join(root,name));await fs.rmdir(root);});
  const sent:string[]=[];let messageNumber=0;const inputs:Array<{conversationId:string;requestId:string;message:string;ownerId:string;trustedPhone?:string}>=[];
  const d:ResponseDependencies={journal:new ResponseJournal(root,"journal-test-secret"),enabled:()=>true,settings:async()=>({enabled:true,testOnly:true,allowedJids:["5511000000001@s.whatsapp.net"],humanChats:[]}),commandPrefix:"#",command:async()=>{},autoReply:async()=>false,welcome:async()=>null,
    generate:async input=>{inputs.push(input);return (await attend(input,deps)).message.content;},persistResponse:async()=>{},send:async(payload,id)=>{sent.push((payload as {text:string}).text);return {kind:"sent",id};},result:async()=>{},audit:()=>{}};
  const send=async(text:string,session="demo-ai-fixture")=>coordinateResponse({sessionId:session,ownerId:"operator",chat:"5511000000001@s.whatsapp.net",messageId:String(++messageNumber),text,fromMe:false,persisted:true,notify:true,connected:true,trustedPhone:"5511000000001"},d);
  await t.test("6. consulta segue o fluxo aprovado ate o encaminhamento a recepcao",async()=>{
    await send("Quero marcar consulta");
    assert.match(sent.at(-1)!,/Convênio/);assert.match(sent.at(-1)!,/Particular/);
    assert.equal(lookups.length,0);assert.equal(providerBodies.length,0);
    await send("1");assert.match(sent.at(-1)!,/Primeira Consulta/);assert.match(sent.at(-1)!,/Retorno/);
    assert.ok(!/30 dias/.test(sent.at(-1)!));
    await send("1");assert.match(sent.at(-1)!,/Gastroenterologia/);
    await send("1");assert.match(sent.at(-1)!,/Horários disponíveis/);assert.match(sent.at(-1)!,/Dra\. Amanda Lobato/);
    await send("05/01/2027");assert.match(sent.at(-1)!,/Nome Completo/);
    await send("Maria Silva Teste, CPF 123.456.789-00, convênio Unimed Demo");
    const final=sent.at(-1)!;
    assert.match(final,/recepção/);assert.match(final,/8900/);
    assert.ok(!final.includes("123.456.789-00"));assert.ok(!/agendamento confirmado|horário reservado/i.test(final));
  });
  await t.test("identificacao fora do menu usa telefone confiavel sem provar identidade",async()=>{
    const before=lookups.length;
    await attend({ownerId:"operator",conversationId:"00000000-0000-4000-8000-000000000090",requestId:"00000000-0000-4000-8000-000000000091",message:"quero agendar, telefone 5511999999999",trustedPhone:"5511000000001"},deps);
    assert.equal((lookups[before] as {phone:string}).phone,"5511000000001");
  });
  await t.test("7. RAG responde pergunta geral sem palavra de menu",async()=>{
    await send("Qual é o preparo para o exame?");assert.ok(queries.length>=1);assert.match(sent.at(-1)!,/siga o preparo informado pela clínica \[1\]/);
  });
  await t.test("8. agenda via identificacao em andamento nao cria nem reserva nada",async()=>{
    const cid="00000000-0000-4000-8000-000000000092";
    await attend({ownerId:"operator",conversationId:cid,requestId:"00000000-0000-4000-8000-000000000093",message:"quero agendar",trustedPhone:"5511000000001"},deps);
    const before=agendaCalls;
    const r=await attend({ownerId:"operator",conversationId:cid,requestId:"00000000-0000-4000-8000-000000000094",message:"Quais horários na agenda?"},deps);
    assert.equal(agendaCalls,before+1);
    assert.match(r.message.content,/Profissional Demo/);assert.match(r.message.content,/Nenhum horário foi reservado/);
  });
  await t.test("9. coleta de dados sequencial completa e encerra com encaminhamento",async()=>{
    await send("2");assert.match(sent.at(-1)!,/Convênio/);
    await send("2");assert.match(sent.at(-1)!,/Primeira Consulta/);
    await send("2");assert.match(sent.at(-1)!,/Proctologia/);
    await send("2");assert.match(sent.at(-1)!,/Horários disponíveis/);
    await send("10/02/2027");assert.match(sent.at(-1)!,/Preferência de turno/);
    await send("Joao Silva Teste");assert.match(sent.at(-1)!,/CPF/);
    await send("987.654.321-00");assert.match(sent.at(-1)!,/turno/);
    await send("manhã");assert.match(sent.at(-1)!,/recepção/);
    assert.equal(new Set(inputs.map(i=>i.conversationId)).size,1);
  });
  await t.test("PII nao vaza para embeddings nem modelo; CPF fica mascarado",async()=>{
    await send("Qual é o telefone da clínica?");const raw=JSON.stringify([...conversations.values()]);
    assert.ok(!/123\.456\.789-00|12345678900|5511999999999/.test(raw));
    assert.ok(!/123\.456\.789-00|12345678900|5511999999999/.test(JSON.stringify([queries,providerBodies])));
  });
  await t.test("same phone on another session has a separate flow context",async()=>{
    const old=inputs.at(-1)!.conversationId;await send("Quero marcar consulta","demo-ai-second");assert.notEqual(inputs.at(-1)!.conversationId,old);assert.match(sent.at(-1)!,/Convênio/);
  });
});

test("integrated clinic scenarios with fictitious services and simulated transport", async t => {
  const original = { ...process.env };
  t.after(() => { process.env = original; });
  process.env.AUTH_SECRET = "integrated-fixture-secret";
  process.env.LLM_ENABLED = "true";
  process.env.LLM_PROVIDER = "openai";
  process.env.LLM_MODEL = "fixture-model";
  process.env.OPENAI_API_KEY = "fixture-key-not-real";

  const root = await fs.mkdtemp(path.join(os.tmpdir(), "whatzap-integrated-"));
  t.after(async () => { await fs.rm(root, { recursive: true, force: true }); });

  let fixtureNumber = 0;
  const createFixture = (options: { lookupOutcome?: "candidate" | "not_found" | "multiple" } = {}) => {
    const id = String(++fixtureNumber);
    const ownerId = `operator-fixture-${id}`;
    const sessionId = `demo-ai-integrated-${id}`;
    const chat = `55110000000${id}@s.whatsapp.net`;
    const conversations = new Map<string, { owner: string; conversation: SavedConversation; messages: SavedMessage[] }>();
    const incoming: string[] = [];
    const persistedOutgoing: string[] = [];
    const sent: string[] = [];
    const knowledgeQueries: string[] = [];
    const lookups: Array<{ phone?: string; fullName?: string; outcome: "candidate" | "not_found" | "multiple" }> = [];
    const agendaQueries: unknown[] = [];
    const audits: Array<{ decision: string; status: string }> = [];
    let failGeneration = false;
    let humanChats: string[] = [];

    const attendance: typeof attendanceDependencies = {
      ...attendanceDependencies,
      clinicId: () => "fictional-test-clinic",
      getConversation: async (owner, conversationId) => {
        const value = conversations.get(conversationId);
        if (value && value.owner !== owner) throw new Error("NOT_FOUND");
        return value || { conversation: null, messages: [] };
      },
      commitTurn: async (owner:string, conversationId:string, requestId:string, version:number, question:string, answer:string, sources:any[]) => {
        let value = conversations.get(conversationId);
        if (!value) {
          value = {
            owner,
            conversation: { id: conversationId, title: "Fictitious case", version: 0, updated_at: "fixture" },
            messages: [],
          };
          conversations.set(conversationId, value);
        }
        if (value.owner !== owner || value.conversation.version !== version) throw new Error("CONFLICT");
        const common = { request_id: requestId, created_at: "fixture" };
        value.messages.push(
          { ...common, role: "user" as const, content: question, position: version * 2, sources: [] },
          { ...common, role: "assistant" as const, content: answer, position: version * 2 + 1, sources }
        );
        value.conversation.version++;
        return { conversationId, message: { role: "assistant" as const, content: answer }, sources };
      },
      lookup: async input => {
        const outcome = options.lookupOutcome || "candidate";
        lookups.push({ ...input, outcome });
        return { outcome };
      },
      clinicQuery: async (payload: any) => {
        agendaQueries.push({ type: "clinicQuery", payload });
        if (payload.action === "medicosPorEspecialidade") return [{ nome: "Dra. Amanda Lobato" }];
        if (payload.action === "slotsPorEspecialidade") return { slots: [{ profissional: "Dra. Amanda Lobato", startsAt: "2027-01-05T10:00:00-03:00", status: "AVAILABLE" }] };
        return { slots: [], professionals: [] };
      },
      availability: async input => {
        agendaQueries.push({ type: "availability", input });
        return {
          professionals: [{ name: "Dra. Amanda Lobato", specialty: "Gastroenterologia" }],
          slots: [{ professional: "Dra. Amanda Lobato", service: "Consulta demo", startsAt: "2027-01-05T10:00:00-03:00", status: "AVAILABLE" }],
        };
      },
      retrieveKnowledge: async question => {
        knowledgeQueries.push(question);
        return [{
          document_id: "approved-fixture",
          version: 1,
          title: "Preparo para colonoscopia",
          source: "Manual de teste aprovado",
          content: "Antes da colonoscopia, siga o preparo fictício aprovado; confirme regras de convênio com a recepção.",
          similarity: 0.99,
        }];
      },
      generateClinicReply: async (messages, _fetcher, sources) => {
        if (failGeneration) throw new Error("SIMULATED_PROVIDER_UNAVAILABLE");
        assert.ok((sources || []).every(source => source.document_id === "approved-fixture"));
        assert.ok(!JSON.stringify(messages).includes("Paciente Fictício"));
        return {
          message: { role: "assistant", content: "Com base na orientação aprovada de teste, confirme detalhes com a recepção." },
          model: "fixture-model",
          provider: "fixture",
        };
      },
    };

    const journal = new ResponseJournal(path.join(root, id), "journal-fixture-secret");
    const dependencies: ResponseDependencies = {
      journal,
      enabled: () => true,
      settings: async () => ({ enabled: true, testOnly: true, allowedJids: [chat], humanChats }),
      commandPrefix: "#",
      command: async () => {},
      autoReply: async () => false,
      welcome: async () => null,
      generate: async input => {
        return (await attend(input, attendance)).message.content;
      },
      persistResponse: async payload => {
        const content = payload && typeof payload === "object" && "text" in payload ? String(payload.text) : "[fixture]";
        persistedOutgoing.push(content);
      },
      send: async (payload, outgoingId) => {
        const content = payload && typeof payload === "object" && "text" in payload ? String(payload.text) : "[fixture]";
        sent.push(content);
        return { kind: "sent", id: outgoingId };
      },
      result: async () => {},
      audit: event => { audits.push(event); },
      humanActive: async () => humanChats.includes(chat),
    };

    return {
      ownerId, sessionId, chat, conversations, incoming, persistedOutgoing, sent,
      knowledgeQueries, lookups, agendaQueries, audits, dependencies, journal,
      setGenerationFailure: (value: boolean) => { failGeneration = value; },
      setHumanActive: (value: boolean) => { humanChats = value ? [chat] : []; },
      receive: async (text: string, messageId: string) => {
        incoming.push(messageId);
        return coordinateResponse({
          sessionId, ownerId, chat, messageId, text, fromMe: false,
          persisted: true, notify: true, connected: true, trustedPhone: chat.split("@")[0],
        }, dependencies);
      },
    };
  };

  await t.test("A — consulta segue o fluxo aprovado e so le agenda, nunca agenda", async () => {
    const f = createFixture();
    assert.equal(await f.receive("Bom dia, quero marcar uma consulta.", "consult-1"), "llm");
    assert.equal(f.incoming.length, 1);
    assert.match(f.sent[0], /Convênio/);
    assert.equal(f.lookups.length, 0);
    assert.equal(await f.receive("1", "consult-2"), "llm");
    assert.match(f.sent.at(-1)!, /Primeira Consulta/);
    assert.equal(await f.receive("1", "consult-3"), "llm");
    assert.match(f.sent.at(-1)!, /Gastroenterologia/);
    assert.equal(await f.receive("1", "consult-4"), "llm");
    assert.equal(f.agendaQueries.filter(q => (q as any).type === "clinicQuery" && (q as any).payload?.action === "slotsPorEspecialidade").length, 1);
    assert.match(f.sent.at(-1)!, /Dra\. Amanda Lobato/);
    assert.equal(await f.receive("05/01/2027", "consult-5"), "llm");
    assert.match(f.sent.at(-1)!, /Nome Completo/);
    assert.equal(await f.receive("Paciente Ficticio Demo, CPF 123.456.789-00, convênio Unimed Demo", "consult-6"), "llm");
    assert.match(f.sent.at(-1)!, /recepção/);
    assert.ok(!/agendamento confirmado|horário reservado|exame confirmado/i.test(f.sent.join(" ")));
  });

  await t.test("B — colonoscopy request begins identification; approved rules come only from RAG", async () => {
    const f = createFixture();
    assert.equal(await f.receive("Gostaria de marcar uma colonoscopia pela Unimed.", "exam-1"), "llm");
    assert.match(f.sent[0], /nome completo/);
    assert.equal(f.lookups.length, 1);
    assert.equal(await f.receive("Quais orientações aprovadas existem sobre preparo e convênio?", "exam-2"), "llm");
    assert.equal(f.knowledgeQueries.length, 1);
    assert.match(f.sent.at(-1)!, /orientação aprovada de teste/);
    assert.ok(!f.sent.some(answer => /Unimed cobre|exame confirmado|agendamento confirmado/i.test(answer)));
  });

  await t.test("C — return request is handed to reception without patient association or booking", async () => {
    const f = createFixture();
    assert.equal(await f.receive("Quero marcar meu retorno com o médico.", "return-1"), "llm");
    assert.match(f.sent[0], /nome completo/);
    assert.equal(await f.receive("Paciente Fictício Demo", "return-2"), "llm");
    assert.match(f.sent.at(-1)!, /data de nascimento/);
    assert.equal(await f.receive("05/04/1990", "return-3"), "llm");
    assert.match(f.sent.at(-1)!, /identidade ainda não foi validada/);
    assert.match(f.sent.at(-1)!, /nenhum cadastro foi associado/i);
    assert.match(f.sent.at(-1)!, /nenhum agendamento foi confirmado/);
    assert.equal(f.agendaQueries.length, 0);
    const saved = JSON.stringify([...f.conversations.values()]);
    assert.ok(!saved.includes("Paciente Fictício Demo"));
    assert.ok(!saved.includes("1990-04-05"));
  });

  await t.test("D — general preparation question retrieves approved RAG content and retains history", async () => {
    const f = createFixture();
    assert.equal(await f.receive("Como funciona o preparo para colonoscopia?", "prep-1"), "llm");
    assert.equal(f.knowledgeQueries.length, 1);
    assert.equal(f.conversations.size, 1);
    const saved = [...f.conversations.values()][0];
    assert.equal(saved.conversation.version, 1);
    assert.equal(saved.messages.length, 2);
    assert.equal(saved.messages[1].sources[0].document_id, "approved-fixture");
    assert.equal(await f.receive("Qual é a fonte?", "prep-2"), "llm");
    assert.equal(f.conversations.get(saved.conversation.id)?.conversation.version, 2);
    assert.equal(await f.receive("Como funciona o preparo para colonoscopia?", "prep-2"), "duplicate");
    assert.equal(f.sent.length, 2);
  });

  await t.test("E — human handoff stops further automatic answers", async () => {
    const f = createFixture();
    assert.equal(await f.receive("Quero falar com uma atendente.", "human-1"), "human");
    assert.equal(f.sent.length, 0);
    f.setHumanActive(true);
    assert.equal(await f.receive("Ainda preciso de ajuda.", "human-2"), "human");
    assert.equal(f.sent.length, 0);
    assert.equal(f.audits.length, 0);
  });

  await t.test("provider failure is durable, sends nothing, and requires human recovery", async () => {
    const f = createFixture();
    f.setGenerationFailure(true);
    assert.equal(await f.receive("Como funciona o preparo para colonoscopia?", "failure-1"), "failed_before_send");
    assert.equal(f.sent.length, 0);
    assert.equal(f.persistedOutgoing.length, 0);
    assert.equal(await f.receive("Tente novamente.", "failure-2"), "human");
    assert.equal(f.sent.length, 0);
    const receipt = await f.journal.read<{ status: string }>(JSON.stringify([f.sessionId, f.chat, "failure-1"]));
    assert.equal(receipt?.status, "failed_before_send");
  });

  await t.test("TESTE 1 — already registered patient is searched, only missing data is requested, then history continues", async () => {
    const f = createFixture({ lookupOutcome: "candidate" });
    assert.equal(await f.receive("Bom dia, já sou paciente da clínica e gostaria de agendar com gastroenterologista.", "registered-1"), "llm");
    assert.equal(f.lookups.length, 1);
    assert.equal(f.lookups[0].outcome, "candidate");
    assert.equal(f.lookups[0].phone, f.chat.split("@")[0]);
    assert.match(f.sent[0], /nome completo/);
    assert.ok(!/validad[oa]|cadastro associado|agendamento confirmado/i.test(f.sent[0]));
    assert.equal(await f.receive("Paciente Fictício Cadastrado", "registered-2"), "llm");
    assert.match(f.sent.at(-1)!, /data de nascimento/);
    assert.equal(await f.receive("10/02/1980", "registered-3"), "llm");
    assert.match(f.sent.at(-1)!, /identidade ainda não foi validada/);
    assert.equal(await f.receive("Quais médicos e horários estão disponíveis?", "registered-4"), "llm");
    assert.equal(f.agendaQueries.length, 1);
    assert.match(f.sent.at(-1)!, /Dra\. Amanda Lobato/);
    assert.match(f.sent.at(-1)!, /Nenhum horário foi reservado/);
    const conversation = [...f.conversations.values()][0];
    assert.ok(conversation.conversation.version >= 3);
    assert.ok(!JSON.stringify(conversation).includes("Paciente Fictício Cadastrado"));
  });

  await t.test("TESTE 2 — no match is sent to reception without creating a duplicate patient", async () => {
    const f = createFixture({ lookupOutcome: "not_found" });
    assert.equal(await f.receive("Quero marcar uma endoscopia, mas nunca fui atendido na clínica.", "new-patient-1"), "llm");
    assert.equal(f.lookups[0].outcome, "not_found");
    assert.match(f.sent[0], /nome completo/);
    assert.equal(await f.receive("Paciente Fictício Novo", "new-patient-2"), "llm");
    assert.match(f.sent.at(-1)!, /data de nascimento/);
    assert.equal(await f.receive("12/03/1992", "new-patient-3"), "llm");
    assert.match(f.sent.at(-1)!, /Nenhum cadastro foi criado/i);
    assert.match(f.sent.at(-1)!, /recepção/i);
    assert.ok(!Object.keys(f.dependencies).some(key => /create.?patient|insert.?patient/i.test(key)));
    assert.ok(!f.persistedOutgoing.some(value => /cadastro criado|paciente criado/i.test(value)));
  });

  await t.test("TESTE 3 — doctor, specialty, insurance and availability use only the demo and approved content", async () => {
    const f = createFixture();
    assert.equal(await f.receive("Quero agendar com a Dra. Amanda Lobato pela Unimed.", "insurance-1"), "llm");
    assert.equal(f.lookups.length, 1);
    assert.match(f.sent[0], /nome completo/);
    assert.equal(await f.receive("Quais informações oficiais existem sobre convênio e especialidade?", "insurance-2"), "llm");
    assert.equal(f.knowledgeQueries.length, 1);
    assert.match(f.sent.at(-1)!, /orientação aprovada de teste/);
    assert.ok(!/Unimed (?:é |está )?aceita|cobertura garantida|consulta confirmada/i.test(f.sent.at(-1)!));
    assert.equal(await f.receive("Quais médicos e horários estão disponíveis?", "insurance-3"), "llm");
    assert.equal(f.agendaQueries.length, 1);
    assert.deepEqual(f.agendaQueries[0], { type: "availability", input: { professional: "Dra. Amanda Lobato", specialty: undefined, service: undefined, payor: "Unimed", paymentMode: "CONVENIO" } });
    assert.match(f.sent.at(-1)!, /Não encontrei profissionais ou horários correspondentes/);
    assert.ok(!/Dra\. Amanda Lobato|cobertura garantida|consulta confirmada/i.test(f.sent.at(-1)!));
    assert.match(f.sent.at(-1)!, /Nenhum horário foi reservado/);
  });

  await t.test("TESTE 4 — private colonoscopy requests use only demo availability and RAG, never book", async () => {
    const f = createFixture();
    assert.equal(await f.receive("Gostaria de agendar uma colonoscopia particular.", "private-exam-1"), "llm");
    assert.equal(f.lookups.length, 1);
    assert.match(f.sent[0], /nome completo/);
    assert.equal(await f.receive("Quais horários estão disponíveis para o exame?", "private-exam-2"), "llm");
    assert.equal(f.agendaQueries.length, 1);
    assert.match(f.sent.at(-1)!, /Nenhum horário foi reservado/);
    assert.equal(await f.receive("Qual é a orientação de procedimento administrativo para atendimento particular?", "private-exam-3"), "llm");
    assert.equal(f.knowledgeQueries.length, 1);
    assert.match(f.sent.at(-1)!, /orientação aprovada de teste/);
    assert.ok(!/colonoscopia (?:marcada|confirmada)|exame agendado/i.test(f.sent.join(" ")));
  });

  await t.test("TESTE 7 — concurrency, persistence recovery and session isolation remain safe", async () => {
    const f = createFixture();
    const first = f.receive("Como funciona o preparo para colonoscopia?", "durability-1");
    const second = f.receive("Quais são as orientações aprovadas?", "durability-2");
    await Promise.all([first, second]);
    assert.equal(f.sent.length, 2);
    const saved = [...f.conversations.values()][0];
    assert.equal(saved.conversation.version, 2);
    const resumed = await f.receive("Qual é a fonte oficial?", "durability-3");
    assert.equal(resumed, "llm");
    assert.equal(f.conversations.get(saved.conversation.id)?.conversation.version, 3);
    assert.ok(!JSON.stringify([...f.conversations.values()]).includes(f.chat.split("@")[0]));

    const other = createFixture();
    assert.equal(await other.receive("Como funciona o preparo para colonoscopia?", "durability-other"), "llm");
    assert.notEqual([...f.conversations.keys()][0], [...other.conversations.keys()][0]);
  });
});

test("existing command and auto-reply handlers with fake socket and database reads",async t=>{
  const messages:unknown[]=[];
  const socket={sendMessage:async(_jid:string,payload:unknown)=>{messages.push(payload);return {key:{id:"fake-outbound"}};}} as unknown as WASocket;
  const message={key:{remoteJid:"5511000000001@s.whatsapp.net",fromMe:false,id:"fixture"},message:{conversation:"#ping"}} as WAMessage;
  const session=mock.method(commandData,"session",async()=>({id:"fixture-session"}));
  const config=mock.method(commandData,"config",async()=>({enabled:true,botMode:"ALL",prefix:"#",enablePing:true}));
  const rules=mock.method(autoReplyData,"rules",async()=>[{keyword:"olá",matchType:"EXACT",response:"Resposta existente",isMedia:false,triggerType:"PRIVATE"}]);
  t.after(()=>{session.mock.restore();config.mock.restore();rules.mock.restore();});
  await t.test("existing ping command sends Pong through fake adapter",async()=>{await handleBotCommand(socket,"demo-ai-fixture",message);assert.match(JSON.stringify(messages),/Pong/);});
  await t.test("existing auto-reply text uses fake adapter without extra listener",async()=>{const count=messages.length;assert.equal(await handleAutoReply(socket,"demo-ai-fixture",{...message,message:{conversation:"Olá"}},{enabled:true,autoReplyMode:"ALL"}),true);assert.equal(messages.length,count+1);});
  await t.test("excluded sender receives no auto-reply",async()=>{const count=messages.length;assert.equal(await handleAutoReply(socket,"demo-ai-fixture",{...message,message:{conversation:"Olá"}},{enabled:true,autoReplyMode:"OWNER"}),false);assert.equal(messages.length,count);});
});

test("clinic fact questions without approved RAG sources are handed to reception without LLM", async () => {
  let modelCalls = 0;
  const deps: typeof attendanceDependencies = {
    ...attendanceDependencies,
    clinicId: () => "fictional-test-clinic",
    getConversation: async () => ({ conversation: null, messages: [] }),
    commitTurn: async (_owner:string, conversationId:string, _request:string, _version:number, _question:string, answer:string, sources:any[]) => ({
      conversationId, message: { role: "assistant" as const, content: answer }, sources,
    }),
    retrieveKnowledge: async () => [],
    generateClinicReply: async () => {
      modelCalls++;
      throw new Error("LLM_MUST_NOT_BE_CALLED");
    },
  };
  const result = await attend({
    ownerId: "fictional-test-owner",
    conversationId: "00000000-0000-4000-8000-000000000001",
    requestId: "00000000-0000-4000-8000-000000000002",
    message: "Qual é o nome do cachorro do diretor da clínica?",
  }, deps);
  assert.match(result.message.content, /fontes aprovadas/);
  assert.match(result.message.content, /recepção precisa confirmar/);
  assert.equal(modelCalls, 0);
  assert.deepEqual(result.sources, []);
});
