import { createResponseJournal } from "../../src/modules/whatsapp/ai/journal";
import { prisma } from "../../src/lib/prisma";
const SESSION="fh8uql", JID="559196324825@s.whatsapp.net";
async function main(){
  const j=createResponseJournal();
  const chat=await j.read<{human:boolean;humanSince?:string}>(JSON.stringify([SESSION,JID]));
  console.log("HUMAN_SINCE",chat?.humanSince,"TTL_MS",process.env.WHATSAPP_HUMAN_PAUSE_TTL_MS||"default-1h");
  const session=await prisma.session.findUnique({where:{sessionId:SESSION},select:{id:true}});
  const contact=await prisma.contact.findUnique({where:{sessionId_jid:{sessionId:session!.id,jid:JID}},select:{id:true,name:true}});
  console.log("CONTACT",JSON.stringify(contact));
  const msgs=await prisma.message.findMany({where:{sessionId:session!.id,remoteJid:JID,fromMe:true},orderBy:{timestamp:"desc"},take:15,select:{id:true,timestamp:true,content:true}});
  console.log("FROM_ME",JSON.stringify(msgs));
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>prisma.$disconnect());
