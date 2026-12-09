// Telefone do paciente → JID WhatsApp / comparação.
// XClinic grava DDD+numero sem DDI (10-11 dígitos); o app grava com 55
// (12-13 dígitos). JID sem DDI (ex.: "9196324825@s.whatsapp.net") não
// entrega — normaliza prefixando 55 quando o número é BR local.
const digits = (v: string | null | undefined) => (v ?? "").replace(/\D/g, "");

// Forma canônica para comparação: DDD+numero, sem DDI 55.
export function nationalPhoneDigits(raw: string | null | undefined): string {
  const d = digits(raw);
  if ((d.length === 12 || d.length === 13) && d.startsWith("55")) {
    const national = d.slice(2);
    if (national.length >= 10 && national.length <= 11) return national;
  }
  return d;
}

export function whatsappJidFromDigits(raw: string | null | undefined): string | null {
  const d = digits(raw);
  if (!d) return null;
  const national = nationalPhoneDigits(d);
  if (national.length >= 10 && national.length <= 11) return `55${national}@s.whatsapp.net`;
  if (national.length >= 12 && national.length <= 15) return `${national}@s.whatsapp.net`;
  return null;
}
