import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { escapeHtml } from './tracking.mjs';

export const emailPattern=/^[A-Z0-9.!#$%&'+/=?^_`{|}~-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i;
const encoded = value => Buffer.from(value).toString('base64').match(/.{1,76}/g)?.join('\r\n') || '';
const part = (type,body) => [
  'Content-Type: text/'+type+'; charset=UTF-8','Content-Transfer-Encoding: base64','',''+encoded(body)
].join('\r\n');

export function formatMessage(row,mid,unsubscribe,address,tracking) {
  const footer = [address,...(unsubscribe?['Unsubscribe: '+unsubscribe,'Email preferences: '+unsubscribe.replace('/unsubscribe/','/preferences/')]:[])];
  const trackedFooter = tracking ? [
    ...(tracking.share?['Share this email: '+tracking.share]:[]),
    'Tracking preferences: '+tracking.preferences
  ] : [];
  const body = [tracking?.body ?? row.body,...footer,...trackedFooter].join('\n\n');
  const headers = [
    'From: '+row.sender,'To: '+row.email,
    'Subject: =?UTF-8?B?'+Buffer.from(row.subject.replace(/[\r\n]+/g,' ')).toString('base64')+'?=',
    'Date: '+new Date().toUTCString(),'Message-ID: '+mid,'MIME-Version: 1.0',
    ...(unsubscribe?['List-Unsubscribe: <'+unsubscribe+'>','List-Unsubscribe-Post: List-Unsubscribe=One-Click']:[])
  ];
  if (!tracking) return headers.join('\r\n')+'\r\n'+part('plain',body)+'\r\n';
  const boundary = randomBytes(16).toString('hex');
  const html = escapeHtml(body).replace(/https?:\/\/[^\s<>]+/g, url=>'<a href="'+url+'">'+url+'</a>').replace(/\r?\n/g,'<br>')+
    '<img src="'+escapeHtml(tracking.image)+'" width="1" height="1" alt="">';
  return [...headers,'Content-Type: multipart/alternative; boundary="'+boundary+'"','','--'+boundary,part('plain',body),
    '--'+boundary,part('html',html),'--'+boundary+'--',''].join('\r\n');
}

export function sendMessage(row,mid,unsubscribe,address,tracking) {
  if (!['marketing','operator-preview'].includes(row.classification)||mid.startsWith('<cms-simulation-')) return {status:1};
  if (!emailPattern.test(row.email)||!emailPattern.test(row.sender)) return {status:1};
  let message;
  try { message=formatMessage(row,mid,unsubscribe,address,tracking); }
  catch { message=formatMessage(row,mid,unsubscribe,address); }
  return spawnSync('/usr/sbin/sendmail',['-i','-f',row.sender,'-t'],{input:message,timeout:20000});
}
