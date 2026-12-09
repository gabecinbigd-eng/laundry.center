export function businessDayAfter(day, count) {
  const date = new Date(day + 'T12:00:00Z');
  while (count > 0) {
    date.setUTCDate(date.getUTCDate() + 1);
    if (![0, 6].includes(date.getUTCDay())) count--;
  }
  return date.toISOString().slice(0, 10);
}

export const acquisitionDay = (date = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(date);

const topics = {
  processing_quote: /(?:processing rate|interchange|per transaction|basis points)/i,
  hardware_price: /(?:hardware pric|price list|unit price|wholesale pric)/i,
  reseller_agreement: /(?:reseller|distributor|partner) agreement/i,
  commissions: /(?:residual|commission|revenue shar)/i,
  sandbox: /(?:sandbox|test credentials|developer portal)/i,
  sample: /(?:sample|evaluation) unit/i,
  meeting: /(?:schedule|book|available for) (?:a |an )?(?:call|meeting|demo)/i,
  decline: /(?:not a fit|unable to partner|not accepting|do not contact|unsubscribe)/i,
};
const requirements = {
  business_identity: /(?:legal business name|DBA|EIN|tax id|formation documents)/i,
  address: /(?:business address|state of formation)/i,
  merchant_volume: /(?:processing volume|merchant count)/i,
  banking: /(?:bank statement|banking details|voided check)/i,
  compliance: /(?:insurance certificate|PCI documentation|tax documentation)/i,
};

export function classifyReply(text, attachments = []) {
  const lines = text.split('\n').map(line => line.trim());
  const material = [...lines, ...attachments.map(file => file.name)];
  return {
    findings: Object.entries(topics).flatMap(([kind, pattern]) => {
      const hit = material.find(line => pattern.test(line));
      return hit ? [{ kind, excerpt: hit.slice(0, 850) }] : [];
    }),
    requirements: Object.entries(requirements).flatMap(([topic, pattern]) =>
      lines.some(line => pattern.test(line) && /(?:need|require|provide|submit|send|please)/i.test(line)) ? [topic] : []),
  };
}
