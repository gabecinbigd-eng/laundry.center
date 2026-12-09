import { parse } from 'csv-parse/sync';
import { dateOnly } from './fleet.mjs';

export const importBytes = 2*1024*1024;
export const importRows = 5000;
export const paymentError = message => Object.assign(new Error(message),{code:'PAYMENT_INPUT'});
export const sourceKey = value => typeof value==='string' && /^[a-z0-9][a-z0-9_-]{0,47}$/.test(value.trim().toLowerCase())
  ? value.trim().toLowerCase() : null;
export const currencyCode = value => typeof value==='string' && /^[A-Z]{3}$/.test(value.trim().toUpperCase())
  ? value.trim().toUpperCase() : null;
export const machineKey = value => typeof value==='string' && value.trim().length<=120 && !/[\u0000-\u001f\u007f]/.test(value)
  ? value.trim() : null;
export const mappingColumns = [
  ['id','Transaction ID','transaction_id',true],
  ['date','Local transaction date','date',true],
  ['amount','Signed amount','amount',true],
  ['machine','Machine ID or serial','machine',false],
  ['turns','Completed machine turns','',false],
  ['currency','Currency code','',false],
];

export function minorUnits(value,unit='major') {
  if (typeof value!=='string') return null;
  const number = value.trim();
  if (unit==='minor') return /^-?\d{1,11}$/.test(number) ? Number(number) || 0 : null;
  if (!/^-?\d{1,9}(\.\d{1,2})?$/.test(number)) return null;
  const [whole,fraction=''] = number.replace(/^-/,'').split('.');
  return (Number(whole)*100+Number(fraction.padEnd(2,'0')))*(number.startsWith('-')?-1:1) || 0;
}

function activityDate(value) {
  if (/^\d{4}-\d\d-\d\d(?:[ T](?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,6})?)?(?:Z|[+-](?:0\d|1[0-4]):[0-5]\d)?)?$/.test(value)) {
    return dateOnly(value.slice(0,10));
  }
  return null;
}

export const genericCsvConnector = {
  id:'csv', label:'Generic CSV mapper', accept:'.csv,.tsv,text/csv,text/tab-separated-values',
  normalize(bytes,options,locationCurrency) {
    if (!Buffer.isBuffer(bytes) || bytes.length===0 || bytes.length>importBytes) {
      throw paymentError('Select a CSV of 2 MB or less.');
    }
    const delimiter = {comma:',',semicolon:';',tab:'\t'}[options.delimiter];
    if (!delimiter || !['major','minor'].includes(options.unit)) throw paymentError('Select a delimiter and amount format.');
    let lines;
    try {
      lines = parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes),{
        delimiter,bom:true,trim:true,skip_empty_lines:true,max_record_size:16384,to:importRows+2,info:true,
      });
    } catch {
      throw paymentError('Use UTF-8 and make sure every CSV row has the same number of correctly quoted fields.');
    }
    const headers = lines.shift()?.record.map(header=>header.trim());
    if (!headers?.length || headers.length>100 || headers.includes('') || new Set(headers).size!==headers.length) {
      throw paymentError('The CSV must have unique, nonempty column headings.');
    }
    if (!lines.length || lines.length>importRows) throw paymentError('Import between 1 and 5,000 data rows at a time.');
    const indexes = new Map();
    for (const [key,label,,required] of mappingColumns) {
      const selected = typeof options[key]==='string' ? options[key].trim() : '';
      if (!required && !selected) continue;
      const index = headers.indexOf(selected);
      if (index<0) throw paymentError('Choose an existing CSV column for '+label.toLowerCase()+'.');
      if ([...indexes.values()].includes(index)) throw paymentError('Map each field to a different column.');
      indexes.set(key,index);
    }
    return lines.map(({record,info})=>{
      const read = field => record[indexes.get(field)]?.trim() ?? '';
      const externalId = machineKey(read('id'));
      const machine = machineKey(read('machine'));
      const date = activityDate(read('date'));
      const amount = minorUnits(read('amount'),options.unit);
      const suppliedTurns = read('turns');
      const currency = indexes.has('currency') ? currencyCode(read('currency')) : locationCurrency;
      const turns = indexes.has('turns') ? (/^\d{1,5}$/.test(suppliedTurns) ? Number(suppliedTurns) : null) :
        Number(Boolean(machine && amount>0));
      if (!externalId || machine===null || !date || amount===null || currency!==locationCurrency ||
        turns===null || turns>65535 || (turns && !machine)) {
        throw paymentError('Check the transaction ID, local date, amount, currency, machine and turns near CSV line '+info.lines+'.');
      }
      return {externalId,machine,date,amount,turns,line:info.lines};
    });
  },
};

// Add connectors that normalize payment exports to the same transaction shape.
export const paymentConnectors = new Map([[genericCsvConnector.id,genericCsvConnector]]);
