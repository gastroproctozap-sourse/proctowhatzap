import { test } from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { coordinateResponse, eligibleForAi, type Incoming, type ResponseDependencies, type SendResult } from "../../src/modules/whatsapp/ai/coordinator";
import { ResponseJournal, scopedId, type ChatState, type Receipt } from "../../src/modules/whatsapp/ai/journal";
import { canAutoReply, selectAutoReply, type ReplyRule } from "../../src/modules/whatsapp/ai/reply-policy";
import { attendanceBlocksAutomation, dispatchIfAutomated } from "../../src/modules/whatsapp/ai/attendance-read-gate";

test("attendance read gate fails closed", async () => {
  const principal = { userId: "owner", authMethod: "session" as const };
  const snapshot = { conversation: { id: "hash", sessionId: "internal" }, state: "AUTOMATED" as const, assignedUserId: null, version: 0 };
  const gate = (getAttendance: Parameters<typeof attendanceBlocksAutomation>[0]["getAttendance"]) =>
    attendanceBlocksAutomation({ getAttendance }, principal, "external", "jid");
  assert.equal(await gate(async () => ({ ok: true, value: snapshot })), false);
  assert.equal(await gate(async () => ({ ok: true, value: { ...snapshot, state: "HUMAN_ACTIVE" } })), true);
  assert.equal(await gate(async () => ({ ok: false, error: "FORBIDDEN" })), true);
  assert.equal(await gate(async () => { throw new Error("unavailable"); }), true);
});

test("scheduled dispatch checks immediately and fails closed before transport", async () => {
  const calls: string[] = [];
  const send = async () => { calls.push("send"); };
  assert.equal(await dispatchIfAutomated(async () => { calls.push("check"); return true; }, send), false);
  assert.deepEqual(calls, ["check"]);
  assert.equal(await dispatchIfAutomated(async () => { throw new Error("unavailable"); }, send), false);
  assert.deepEqual(calls, ["check"]);
  assert.equal(await dispatchIfAutomated(async () => { calls.push("check"); return false; }, send), true);
  assert.deepEqual(calls, ["check", "check", "send"]);
});

test("scheduler uses the external session identifier and pre-send gate", async () => {
  const source = await readFile(new URL("../../src/modules/whatsapp/scheduler.ts", import.meta.url), "utf8");
  assert.match(source, /waManager\.getInstance\(msg\.session\.sessionId\)/);
  assert.match(source, /attendanceBlocksAutomation\(attendanceService,[\s\S]*?msg\.session\.sessionId,\s*msg\.jid\)/);
  assert.ok(source.indexOf("requireAttendanceHistoryProvider();") < source.indexOf("socket.sendMessage("));
  assert.ok(source.indexOf("dispatchIfAutomated(") < source.indexOf("socket.sendMessage("));
});

const incoming:Incoming={sessionId:"demo-ai-fixture",ownerId:"operator-fixture",chat:"5511000000001@s.whatsapp.net",messageId:"incoming-1",text:"Qual o endereço?",fromMe:false,persisted:true,notify:true,connected:true,trustedPhone:"5511000000001"};
async function fixture(t:{after:(fn:()=>Promise<void>)=>void}) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"whatzap-ai-test-"));
  t.after(async()=>{for(const name of await fs.readdir(root)){await fs.unlink(path.join(root,name));}await fs.rmdir(root);});
  const events:string[]=[]; const generated:unknown[]=[]; const sent:unknown[]=[];
  const d:ResponseDependencies={journal:new ResponseJournal(root,"test-secret"),enabled:()=>true,settings:async()=>({enabled:true,testOnly:true,allowedJids:[incoming.chat],humanChats:[]}),commandPrefix:"#",command:async send=>{events.push("command");await send({text:"Pong!"});},autoReply:async()=>false,welcome:async()=>null,
    generate:async input=>{events.push("generate");generated.push(input);return "Resposta fictícia";},persistResponse:async()=>{events.push("persist_response");},send:async(payload,id)=>{events.push("send");sent.push(payload);return {kind:"sent",id};},result:async()=>{events.push("result");},audit:()=>{events.push("audit");}};
  return {root,d,events,generated,sent};
}
test("controlled WhatsApp response coordinator",async t=>{
  await t.test("1. requires a persisted incoming message before any response",async t=>{
    const f=await fixture(t);assert.equal(await coordinateResponse({...incoming,persisted:false},f.d),"ineligible");assert.equal(f.events.length,0);
    await coordinateResponse(incoming,f.d);assert.ok(f.events.indexOf("persist_response")<f.events.indexOf("send"));assert.ok(f.events.indexOf("send")<f.events.indexOf("result"));
  });
  await t.test("2. active human service has priority",async t=>{
    const f=await fixture(t);f.d.settings=async()=>({enabled:true,testOnly:true,allowedJids:[incoming.chat],humanChats:[incoming.chat]});
    assert.equal(await coordinateResponse(incoming,f.d),"human");assert.equal(f.sent.length,0);assert.equal(f.generated.length,0);
  });
  await t.test("attendance gate stops generation and rechecks before dispatch",async t=>{
    const active=await fixture(t);
    active.d.humanActive=async()=>true;
    assert.equal(await coordinateResponse(incoming,active.d),"human");
    assert.equal(active.generated.length,0);
    assert.equal(active.sent.length,0);
    const changed=await fixture(t);
    let checks=0;
    changed.d.humanActive=async()=>++checks>1;
    await coordinateResponse(incoming,changed.d);
    assert.equal(changed.generated.length,1);
    assert.equal(changed.sent.length,0);
    assert.equal(checks,2);
  });
  await t.test("3. existing command is exclusive",async t=>{
    const f=await fixture(t);f.d.autoReply=async()=>{throw new Error("Auto reply must not run");};
    assert.equal(await coordinateResponse({...incoming,text:"#ping"},f.d),"command");assert.equal(f.sent.length,1);assert.equal(f.generated.length,0);assert.ok(f.events.includes("command"));
  });
  await t.test("4. matching auto-reply prevents LLM response",async t=>{
    const f=await fixture(t);f.d.autoReply=async send=>{await send({text:"Resposta cadastrada"});return true;};
    assert.equal(await coordinateResponse(incoming,f.d),"auto_reply");assert.equal(f.sent.length,1);assert.equal(f.generated.length,0);
  });
  await t.test("5. eligible private message reaches shared attendance with trusted phone",async t=>{
    const f=await fixture(t);assert.equal(await coordinateResponse(incoming,f.d),"llm");
    assert.equal(f.generated.length,1);assert.equal((f.generated[0] as {trustedPhone:string}).trustedPhone,incoming.trustedPhone);assert.equal(f.sent.length,1);
  });
  await t.test("9. same chat keeps conversation identity across multiple messages",async t=>{
    const f=await fixture(t);await coordinateResponse(incoming,f.d);await coordinateResponse({...incoming,messageId:"incoming-2"},f.d);
    const inputs=f.generated as Array<{conversationId:string;requestId:string}>;
    assert.equal(inputs[0].conversationId,inputs[1].conversationId);assert.notEqual(inputs[0].requestId,inputs[1].requestId);
  });
  await t.test("9b. media response sends image with response text as caption",async t=>{
    const f=await fixture(t);const image=Buffer.from("fake-jpeg");
    f.d.generate=async()=>({text:"Saudação de teste",media:{image}});
    assert.equal(await coordinateResponse(incoming,f.d),"llm");
    assert.equal(f.sent.length,1);
    const payload=f.sent[0] as {image:Buffer;caption:string};
    assert.deepEqual(payload.image,image);assert.equal(payload.caption,"Saudação de teste");
  });
  await t.test("9c. text-only response keeps plain text payload",async t=>{
    const f=await fixture(t);
    assert.equal(await coordinateResponse(incoming,f.d),"llm");
    assert.deepEqual(f.sent[0],{text:"Resposta fictícia"});
  });
  await t.test("9d. patient activity resets inactivity cycle; duplicates do not",async t=>{
    const f=await fixture(t);const activity:string[]=[];
    f.d.onPatientActivity=async input=>{activity.push(`${input.sessionId}:${input.chat}`);};
    assert.equal(await coordinateResponse(incoming,f.d),"llm");
    assert.equal(await coordinateResponse(incoming,f.d),"duplicate");
    assert.deepEqual(activity,[`${incoming.sessionId}:${incoming.chat}`]);
  });
  await t.test("10. duplicate incoming or webhook replay never resends",async t=>{
    const f=await fixture(t);await coordinateResponse(incoming,f.d);assert.equal(await coordinateResponse(incoming,f.d),"duplicate");assert.equal(f.sent.length,1);assert.equal(f.generated.length,1);
  });
  await t.test("11. concurrent messages are serialized per chat",async t=>{
    const f=await fixture(t);let running=0;let maximum=0;f.d.generate=async()=>{running++;maximum=Math.max(maximum,running);await new Promise(r=>setTimeout(r,20));running--;return "Resposta";};
    await Promise.all([coordinateResponse(incoming,f.d),coordinateResponse({...incoming,messageId:"second"},f.d),coordinateResponse(incoming,f.d)]);
    assert.equal(maximum,1);assert.equal(f.sent.length,2);
  });
  await t.test("12. reconnect and new journal instance preserve idempotence",async t=>{
    const f=await fixture(t);await coordinateResponse(incoming,f.d);f.d.journal=new ResponseJournal(f.root,"test-secret");assert.equal(await coordinateResponse(incoming,f.d),"duplicate");assert.equal(f.sent.length,1);
  });
  await t.test("13. LLM failure is durable and does not send or retry",async t=>{
    const f=await fixture(t);f.d.generate=async()=>{throw new Error("private provider detail");};assert.equal(await coordinateResponse(incoming,f.d),"failed_before_send");
    assert.equal(await coordinateResponse(incoming,f.d),"duplicate");assert.equal(f.sent.length,0);
    assert.equal(await coordinateResponse({...incoming,messageId:"after-failure"},f.d),"failed_before_send");
    const scope=JSON.stringify([incoming.sessionId,incoming.chat]);
    assert.notEqual((await f.d.journal.read<ChatState>(scope))?.human,true);
  });
  for(const outcome of ["failed","unknown"] as const)await t.test(`${outcome==="failed"?14:15}. ${outcome} send ${outcome==="unknown"?"pauses":"does not pause"} automatic service`,async t=>{
    const f=await fixture(t);f.d.send=async()=>({kind:outcome});await coordinateResponse(incoming,f.d);
    assert.equal(await coordinateResponse(incoming,f.d),"duplicate");
    assert.equal(await coordinateResponse({...incoming,messageId:"next"},f.d),outcome==="unknown"?"human":"failed");
    const chat=await f.d.journal.read<ChatState>(JSON.stringify([incoming.sessionId,incoming.chat]));
    assert.equal(chat?.human,outcome==="unknown");
    const receipt=await f.d.journal.read<Receipt>(JSON.stringify([incoming.sessionId,incoming.chat,incoming.messageId]));assert.equal(receipt?.status,outcome);
  });
  await t.test("15b. expired human pause releases automatically",async t=>{
    const f=await fixture(t);
    const scope=JSON.stringify([incoming.sessionId,incoming.chat]);
    await f.d.journal.write(scope,{human:true,botIds:[],humanSince:new Date(Date.now()-2*60*60*1000).toISOString()});
    assert.equal(await coordinateResponse(incoming,f.d),"llm");
    assert.equal(f.sent.length,1);
    assert.equal((await f.d.journal.read<ChatState>(scope))?.human,false);
  });
  await t.test("15c. legacy human flag without timestamp is released",async t=>{
    const f=await fixture(t);
    const scope=JSON.stringify([incoming.sessionId,incoming.chat]);
    await f.d.journal.write(scope,{human:true,botIds:[]});
    assert.equal(await coordinateResponse(incoming,f.d),"llm");
    assert.equal((await f.d.journal.read<ChatState>(scope))?.human,false);
  });
  await t.test("16. sessions cannot share conversation or receipt identities",async t=>{
    const f=await fixture(t);await coordinateResponse(incoming,f.d);await coordinateResponse({...incoming,sessionId:"demo-ai-other-session"},f.d);
    const inputs=f.generated as Array<{conversationId:string;requestId:string}>;assert.notEqual(inputs[0].conversationId,inputs[1].conversationId);assert.notEqual(inputs[0].requestId,inputs[1].requestId);
  });
  await t.test("17. disabled AI does not generate or send",async t=>{
    const f=await fixture(t);f.d.enabled=()=>false;await coordinateResponse(incoming,f.d);assert.equal(f.generated.length,0);assert.equal(f.sent.length,0);
  });
  await t.test("18. coordinator has no patient creation or appointment confirmation capability",async t=>{
    const f=await fixture(t);await coordinateResponse({...incoming,text:"Confirme consulta e crie paciente"},f.d);
    assert.ok(!Object.keys(f.d).some(k=>/createPatient|confirmAppointment|book/.test(k)));
  });
  await t.test("human operator replying pauses subsequent inbound AI",async t=>{
    const f=await fixture(t);await coordinateResponse({...incoming,messageId:"manual",fromMe:true,text:"Vou continuar seu atendimento"},f.d);
    assert.equal(await coordinateResponse(incoming,f.d),"human");assert.equal(f.generated.length,0);
  });
  await t.test("non-bot fromMe records intervention and bot echoes do not",async t=>{
    const f=await fixture(t);let records=0;
    f.d.recordExternalIntervention=async()=>{records++;};
    assert.equal(await coordinateResponse({...incoming,fromMe:true,messageId:"manual-1"},f.d),"human");
    assert.equal(records,1);
    const scope=JSON.stringify([incoming.sessionId,incoming.chat]);
    await f.d.journal.write(scope,{human:false,botIds:["bot-1"]});
    assert.equal(await coordinateResponse({...incoming,fromMe:true,messageId:"bot-1"},f.d),"bot_echo");
    assert.equal(records,1);
  });
  await t.test("failed intervention pauses and permits a later intervention retry",async t=>{
    const f=await fixture(t);
    f.d.recordExternalIntervention=async()=>{throw new Error("unavailable");};
    const manual={...incoming,fromMe:true,messageId:"manual-failure"};
    assert.equal(await coordinateResponse(manual,f.d),"human");
    assert.equal((await f.d.journal.read<ChatState>(JSON.stringify([manual.sessionId,manual.chat])))?.human,true);
    assert.deepEqual(await f.d.journal.read(JSON.stringify([manual.sessionId,manual.chat,manual.messageId])),{status:"human",decision:"outgoing_pause"});
    let recorded=0;f.d.recordExternalIntervention=async()=>{recorded++;};
    assert.equal(await coordinateResponse(manual,f.d),"duplicate");
    assert.equal(recorded,1);
    assert.equal(f.sent.length,0);
  });
  await t.test("manual fromMe messages persist human state and stop auto-reply in every mode",async t=>{
    for(const mode of ["OWNER","ALL","SPECIFIC","BLACKLIST"] as const){
      await t.test(`auto-reply mode ${mode}`,async t=>{
        const f=await fixture(t);
        const config={enabled:true,autoReplyMode:mode,autoReplyAllowedJids:[incoming.chat],autoReplyBlockedJids:[]};
        const wouldReply=canAutoReply(config,true,incoming.chat);
        if(mode==="OWNER")assert.equal(wouldReply,true);
        let autoReplyCalls=0;
        f.d.autoReply=async send=>{
          autoReplyCalls++;
          if(wouldReply)await send({text:"Resposta automática"});
          return wouldReply;
        };
        const manual={...incoming,messageId:`manual-${mode}`,text:"Vou continuar seu atendimento",fromMe:true};
        const scope=JSON.stringify([manual.sessionId,manual.chat]);
        const receiptKey=JSON.stringify([manual.sessionId,manual.chat,manual.messageId]);

        assert.equal(await coordinateResponse(manual,f.d),"human");
        assert.equal((await f.d.journal.read<ChatState>(scope))?.human,true);
        assert.deepEqual(await f.d.journal.read<Receipt>(receiptKey),{status:"human",decision:"outgoing_pause"});
        assert.equal(autoReplyCalls,0);
        assert.equal(f.generated.length,0);
        assert.equal(f.sent.length,0);
        assert.equal(await coordinateResponse(manual,f.d),"duplicate");
        assert.equal(autoReplyCalls,0);

        assert.equal(await coordinateResponse({...incoming,messageId:`after-${mode}`},f.d),"human");
        assert.equal(autoReplyCalls,0);
        assert.equal(f.generated.length,0);
        assert.equal(f.sent.length,0);
      });
    }
  });
  await t.test("bot echoes and explicit fromMe commands retain their existing handling",async t=>{
    const echo=await fixture(t);
    await echo.d.journal.write(JSON.stringify([incoming.sessionId,incoming.chat]),{human:false,botIds:["bot-echo"]});
    assert.equal(await coordinateResponse({...incoming,messageId:"bot-echo",fromMe:true},echo.d),"bot_echo");
    assert.equal((await echo.d.journal.read<ChatState>(JSON.stringify([incoming.sessionId,incoming.chat])))?.human,false);
    assert.equal(echo.sent.length,0);
    assert.equal(echo.generated.length,0);

    const command=await fixture(t);
    const result=await coordinateResponse({...incoming,messageId:"manual-command",text:"#ping",fromMe:true},command.d);
    assert.equal(result,"command");
    assert.ok(command.events.includes("command"));
    assert.equal(command.generated.length,0);
    assert.equal(command.sent.length,1);
    assert.equal((await command.d.journal.read<ChatState>(JSON.stringify([incoming.sessionId,incoming.chat])))?.human,false);
  });
  await t.test("failed human-state persistence rejects before automatic response and later state check remains fail-closed",async t=>{
    const f=await fixture(t);
    let autoReplyCalls=0;
    f.d.autoReply=async()=>{autoReplyCalls++;return true;};
    const scope=JSON.stringify([incoming.sessionId,incoming.chat]);
    const write=f.d.journal.write.bind(f.d.journal);
    f.d.journal.write=async(key,value)=>{
      if(key===scope)throw new Error("human state persistence failed");
      await write(key,value);
    };

    await assert.rejects(
      coordinateResponse({...incoming,messageId:"manual-persist-failure",fromMe:true},f.d),
      /human state persistence failed/
    );
    assert.equal(autoReplyCalls,0);
    assert.equal(f.generated.length,0);
    assert.equal(f.sent.length,0);

    f.d.journal.write=write;
    f.d.humanActive=async()=>true;
    assert.equal(await coordinateResponse({...incoming,messageId:"after-persist-failure"},f.d),"human");
    assert.equal(autoReplyCalls,0);
    assert.equal(f.generated.length,0);
    assert.equal(f.sent.length,0);
  });
  await t.test("explicit human request pauses but informational mention of reception does not",async t=>{
    const f=await fixture(t);
    let notified=0;
    f.d.notifyHumanReferral=async()=>{notified++;};
    assert.equal(await coordinateResponse({...incoming,text:"Quero falar com a recepção"},f.d),"human");
    assert.equal(f.generated.length,0);
    assert.equal(notified,1);
    const referrals=await f.d.journal.listHumanReferrals(incoming.sessionId);
    assert.equal(referrals.length,1);
    assert.equal(referrals[0].jid,incoming.chat);
    assert.equal(referrals[0].messageId,incoming.messageId);
    const referralReceipt=await f.d.journal.read<Receipt>(JSON.stringify([incoming.sessionId,incoming.chat,incoming.messageId]));
    assert.equal(referralReceipt?.decision,"human_request");
    await f.d.journal.removeHumanReferral(incoming.sessionId,incoming.chat);
    assert.deepEqual(await f.d.journal.listHumanReferrals(incoming.sessionId),[]);
    const other=await fixture(t);assert.equal(await coordinateResponse({...incoming,text:"Qual é o horário da recepção?"},other.d),"llm");
    assert.deepEqual(await other.d.journal.listHumanReferrals(incoming.sessionId),[]);
  });
  await t.test("accepted human handoff classifies receipt for the reception queue",async t=>{
    const f=await fixture(t);
    let notified=0;let generateCalls=0;
    f.d.notifyHumanReferral=async()=>{notified++;};
    f.d.generate=async()=>{generateCalls++;return {text:"Perfeito! Vou te encaminhar para um atendente da recepção.",humanHandoff:true};};
    assert.equal(await coordinateResponse(incoming,f.d),"human_request");
    assert.equal(f.sent.length,1);
    assert.equal(notified,1);
    const receipt=await f.d.journal.read<Receipt>(JSON.stringify([incoming.sessionId,incoming.chat,incoming.messageId]));
    assert.equal(receipt?.status,"human");
    assert.equal(receipt?.decision,"human_request");
    assert.equal(receipt?.response,"Perfeito! Vou te encaminhar para um atendente da recepção.");
    assert.ok(receipt?.outgoingId);
    const chat=await f.d.journal.read<ChatState>(JSON.stringify([incoming.sessionId,incoming.chat]));
    assert.equal(chat?.human,true);
    assert.equal((await f.d.journal.listHumanReferrals(incoming.sessionId)).length,1);
    // replay não duplica encaminhamento nem reenvia; o repair re-indexa
    // a referência e re-notifica os handlers elegíveis (semântica existente)
    assert.equal(await coordinateResponse(incoming,f.d),"duplicate");
    assert.equal(f.sent.length,1);
    assert.equal(notified,2);
    assert.equal((await f.d.journal.listHumanReferrals(incoming.sessionId)).length,1);
    // mensagens seguintes ficam bloqueadas enquanto a pausa estiver ativa
    assert.equal(await coordinateResponse({...incoming,messageId:"after-handoff"},f.d),"human");
    assert.equal(generateCalls,1);
  });
  await t.test("handoff classification survives referral persistence failure",async t=>{
    const f=await fixture(t);
    const write=f.d.journal.write.bind(f.d.journal);
    f.d.journal.write=async(key,value)=>{
      if(key===JSON.stringify(["human-referrals",incoming.sessionId]))throw new Error("referral store unavailable");
      await write(key,value);
    };
    f.d.generate=async()=>({text:"Encaminhando para a recepção.",humanHandoff:true});
    assert.equal(await coordinateResponse(incoming,f.d),"human_request");
    const receipt=await f.d.journal.read<Receipt>(JSON.stringify([incoming.sessionId,incoming.chat,incoming.messageId]));
    assert.equal(receipt?.status,"human");
    assert.equal(receipt?.decision,"human_request");
    const chat=await f.d.journal.read<ChatState>(JSON.stringify([incoming.sessionId,incoming.chat]));
    assert.equal(chat?.human,true);
    f.d.journal.write=write;
    // replay repara a referência ausente na fila
    assert.equal(await coordinateResponse(incoming,f.d),"duplicate");
    assert.equal((await f.d.journal.listHumanReferrals(incoming.sessionId)).length,1);
  });
  await t.test("a persisted referral is reindexed after queue notification fails",async t=>{
    const f=await fixture(t);
    let attempts=0;
    f.d.notifyHumanReferral=async()=>{attempts++;if(attempts===1)throw new Error("queue unavailable");};
    await assert.rejects(
      coordinateResponse({...incoming,text:"Quero falar com a recepção"},f.d),
      /queue unavailable/
    );
    assert.equal((await f.d.journal.listHumanReferrals(incoming.sessionId)).length,1);
    assert.equal(await coordinateResponse({...incoming,text:"Quero falar com a recepção"},f.d),"duplicate");
    assert.equal(attempts,2);
    assert.equal((await f.d.journal.listHumanReferrals(incoming.sessionId)).length,1);
    assert.equal(f.generated.length,0);
    assert.equal(f.sent.length,0);
  });
  await t.test("human takeover during generation suppresses a queued response",async t=>{
    const f=await fixture(t);let human=false;f.d.humanActive=async()=>human;f.d.generate=async()=>{human=true;return "Não enviar";};
    await coordinateResponse(incoming,f.d);assert.equal(f.sent.length,0);
  });
  await t.test("manual takeover can acquire the chat lock while AI generation is pending",async t=>{
    const f=await fixture(t);
    let releaseGeneration!:(value:string)=>void;
    let markGenerationStarted!:()=>void;
    const generationStarted=new Promise<void>(resolve=>{markGenerationStarted=resolve;});
    const generation=new Promise<string>(resolve=>{releaseGeneration=resolve;});
    f.d.generate=async()=>{markGenerationStarted();return generation;};
    const pendingAi=coordinateResponse(incoming,f.d);
    await generationStarted;
    assert.equal(await coordinateResponse({...incoming,messageId:"manual-during-generation",fromMe:true,text:"Vou assumir"},f.d),"human");
    releaseGeneration("Não enviar");
    assert.equal(await pendingAi,"human");
    assert.equal(f.sent.length,0);
    assert.ok(f.events.includes("result"));
  });
  await t.test("takeover after transport dispatch cannot cancel an in-flight send",async t=>{
    const f=await fixture(t);
    let releaseTransport!:(value:SendResult)=>void;
    let markDispatchStarted!:()=>void;
    const dispatchStarted=new Promise<void>(resolve=>{markDispatchStarted=resolve;});
    const transport=new Promise<SendResult>(resolve=>{releaseTransport=resolve;});
    f.d.send=async(_payload,id)=>{f.sent.push("dispatched");markDispatchStarted();const outcome=await transport;return outcome.kind==="sent"?{kind:"sent",id}:outcome;};
    const pendingAi=coordinateResponse(incoming,f.d);
    await dispatchStarted;
    assert.equal(await coordinateResponse({...incoming,messageId:"manual-after-dispatch",fromMe:true,text:"Vou assumir"},f.d),"human");
    releaseTransport({kind:"sent",id:scopedId(incoming.sessionId,incoming.chat,incoming.messageId,"0").replace(/-/g,"").toUpperCase()});
    assert.equal(await pendingAi,"llm");
    assert.equal(f.sent.length,1);
  });
  await t.test("in-flight unknown state after restart requires review",async t=>{
    const f=await fixture(t);await f.d.journal.write(JSON.stringify([incoming.sessionId,incoming.chat,incoming.messageId]),{status:"sending"});
    assert.equal(await coordinateResponse(incoming,f.d),"duplicate");assert.equal(await coordinateResponse({...incoming,messageId:"next"},f.d),"human");assert.equal(f.sent.length,0);
  });
  await t.test("transport exceptions are unknown and never trigger fallback",async t=>{
    const f=await fixture(t);f.d.send=async()=>{throw new Error("network uncertain");};assert.equal(await coordinateResponse(incoming,f.d),"unknown");assert.equal(await coordinateResponse(incoming,f.d),"duplicate");
  });
  await t.test("welcome and LLM cannot both respond to the same message",async t=>{
    const f=await fixture(t);f.d.welcome=async()=>"Bem-vindo";assert.equal(await coordinateResponse(incoming,f.d),"welcome");assert.equal(f.generated.length,0);assert.equal(f.sent.length,1);
  });
  await t.test("non-demo, groups, disallowed sessions and history are ineligible for AI",async t=>{
    const f=await fixture(t);const settings=await f.d.settings();
    for(const value of [{...incoming,sessionId:"production"},{...incoming,chat:"group@g.us"},{...incoming,fromMe:true},{...incoming,connected:false}])assert.equal(eligibleForAi(value,settings,true),false);
    // testOnly=false habilita sessões operacionais (ex.: número real da clínica);
    // allowedJids vazio continua restritivo apenas em modo teste.
    assert.equal(eligibleForAi(incoming,{...settings,testOnly:false},true),true);assert.equal(eligibleForAi(incoming,{...settings,allowedJids:[]},true),false);
    assert.equal(await coordinateResponse({...incoming,notify:false},f.d),"ineligible");
  });
  await t.test("journal stores encrypted payloads and authentication binds each record",async t=>{
    const f=await fixture(t);await f.d.journal.write("record",{name:"Paciente Ficticio",phone:"5511999999999"});
    const raw=(await Promise.all((await fs.readdir(f.root)).map(n=>fs.readFile(path.join(f.root,n),"utf8")))).join("");assert.ok(!/Paciente Ficticio|5511999999999/.test(raw));
    await assert.rejects(new ResponseJournal(f.root,"wrong-secret").read("record"));
  });
  await t.test("unknown commands do not fall through to auto-reply or AI",async t=>{
    const f=await fixture(t);f.d.command=async()=>{};await coordinateResponse({...incoming,text:"#unknown"},f.d);assert.equal(f.sent.length,0);assert.equal(f.generated.length,0);
  });
  await t.test("disabling AI while generating blocks delivery",async t=>{
    const f=await fixture(t);let enabled=true;f.d.enabled=()=>enabled;f.d.generate=async()=>{enabled=false;return "Não enviar";};await coordinateResponse(incoming,f.d);assert.equal(f.sent.length,0);
  });
  await t.test("journal states before transport are persisted",async t=>{
    const f=await fixture(t);f.d.send=async(_payload,id):Promise<SendResult>=>{const r=await f.d.journal.read<Receipt>(JSON.stringify([incoming.sessionId,incoming.chat,incoming.messageId]));assert.equal(r?.status,"sending");return {kind:"sent",id};};await coordinateResponse(incoming,f.d);
  });
  await t.test("P0: handoff e takeover encerram o fluxo da conversa via endFlow",async t=>{
    // Pedido explícito de humano → endFlow com sessionId+chat.
    const f1=await fixture(t);const ended1:string[]=[];
    f1.d.endFlow=async input=>{ended1.push(`${input.sessionId}:${input.chat}`);};
    assert.equal(await coordinateResponse({...incoming,text:"Quero falar com a recepção"},f1.d),"human");
    assert.deepEqual(ended1,[`${incoming.sessionId}:${incoming.chat}`]);
    // Handoff aceito pelo attend → endFlow também encerra o fluxo.
    const f2=await fixture(t);const ended2:string[]=[];
    f2.d.endFlow=async input=>{ended2.push(input.chat);};
    f2.d.generate=async()=>({text:"Encaminhando para a recepção.",humanHandoff:true});
    assert.equal(await coordinateResponse(incoming,f2.d),"human_request");
    assert.deepEqual(ended2,[incoming.chat]);
    // Takeover manual (fromMe) → endFlow.
    const f3=await fixture(t);const ended3:string[]=[];
    f3.d.endFlow=async input=>{ended3.push(input.chat);};
    assert.equal(await coordinateResponse({...incoming,messageId:"manual-endflow",fromMe:true,text:"Vou assumir"},f3.d),"human");
    assert.deepEqual(ended3,[incoming.chat]);
    // Resposta normal da IA → endFlow NÃO é chamado.
    const f4=await fixture(t);let calls=0;
    f4.d.endFlow=async()=>{calls++;};
    assert.equal(await coordinateResponse(incoming,f4.d),"llm");
    assert.equal(calls,0);
  });
});

test("auto-reply mode and context regression",async t=>{
  for(const [mode,fromMe,expected] of [["ALL",false,true],["ALL",true,false],["OWNER",true,true],["OWNER",false,false],["SPECIFIC",false,true],["SPECIFIC",true,false],["BLACKLIST",false,false]] as const){
    await t.test(`${mode} fromMe=${fromMe}`,()=>assert.equal(canAutoReply({enabled:true,autoReplyMode:mode,autoReplyAllowedJids:["5511"],autoReplyBlockedJids:["5511"]},fromMe,incoming.chat),expected));
  }
  await t.test("disabled, missing lists and blacklist defaults preserved",()=>{
    assert.equal(canAutoReply({enabled:false},false,incoming.chat),false);assert.equal(canAutoReply({enabled:true,autoReplyMode:"SPECIFIC"},false,incoming.chat),false);assert.equal(canAutoReply({enabled:true,autoReplyMode:"BLACKLIST"},false,incoming.chat),true);
  });
  await t.test("EXACT CONTAINS REGEX and private/group context preserved",()=>{
    const rule:ReplyRule={keyword:"olá",matchType:"EXACT",response:"Olá",isMedia:false,triggerType:"PRIVATE"};const config={enabled:true};
    assert.ok(selectAutoReply(config,[rule],false,incoming.chat,incoming.chat,"OLÁ"));
    assert.equal(selectAutoReply(config,[rule],false,incoming.chat,"group@g.us","olá"),null);
    assert.ok(selectAutoReply(config,[{...rule,matchType:"CONTAINS"}],false,incoming.chat,incoming.chat,"olá você"));
    assert.ok(selectAutoReply(config,[{...rule,keyword:"^oi",matchType:"REGEX"}],false,incoming.chat,incoming.chat,"Oi"));
    assert.equal(selectAutoReply(config,[{...rule,keyword:"[",matchType:"REGEX"}],false,incoming.chat,incoming.chat,"oi"),null);
  });
  await t.test("deterministic IDs are stable but separated by session and message",()=>{assert.equal(scopedId("a","b"),scopedId("a","b"));assert.notEqual(scopedId("a","b"),scopedId("b","a"));});
});

test("menu interativo: saudação antiga nunca é transmitida e falha cai em fallback curto",async t=>{
  // Cenário 1: resposta vazia intencional (só card) + interativo OK →
  // nenhum texto é enviado.
  const ok=await fixture(t);
  ok.d.generate=async()=>({text:"",interactive:{viewOnceMessage:{message:{}}}});
  const interactivePayloads:unknown[]=[];
  ok.d.send=async(payload,id)=>{ok.sent.push(payload);if(payload&&typeof payload==="object"&&!("text" in payload))interactivePayloads.push(payload);return {kind:"sent",id};};
  await coordinateResponse(incoming,ok.d);
  const okTexts=ok.sent.filter(p=>p&&typeof p==="object"&&"text" in p).map(p=>(p as {text:string}).text);
  assert.equal(okTexts.length,0,"nenhum texto deveria sair quando só o card é enviado");
  assert.equal(interactivePayloads.length,1);

  // Cenário 2: interativo falha → fallback curto; textos legados
  // (saudação/menu numerado) jamais aparecem em nenhum payload.
  const fail=await fixture(t);
  fail.d.generate=async()=>({text:"",interactive:{viewOnceMessage:{message:{}}}});
  fail.d.send=async(payload,id)=>{fail.sent.push(payload);if(payload&&typeof payload==="object"&&!("text" in payload))return {kind:"unknown"};return {kind:"sent",id};};
  await coordinateResponse(incoming,fail.d);
  const texts=fail.sent.filter(p=>p&&typeof p==="object"&&"text" in p).map(p=>(p as {text:string}).text);
  assert.equal(texts.length,1,"fallback textual único esperado");
  assert.match(texts[0],/MENU/);
  for(const payload of fail.sent){
    const body=payload&&typeof payload==="object"?(payload as {text?:string;caption?:string}).text ?? (payload as {caption?:string}).caption ?? "":"";
    assert.ok(!body.includes("Seja muito bem-vindo"),"saudação antiga vazou");
    assert.ok(!/^1\s*[-–.)]?\s*Exames/m.test(body),"menu numerado antigo vazou");
  }
});
