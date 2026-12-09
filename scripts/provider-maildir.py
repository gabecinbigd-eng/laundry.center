"""Extract only matching messages from the authorized cPanel Maildir. Never run attachments."""
import base64
import datetime
from email import policy
from email.parser import BytesParser
from email.utils import parseaddr, parsedate_to_datetime
import hashlib
import json
from pathlib import Path
import re
import sys

MAX_MESSAGE = 12*1024*1024
MAX_ATTACHMENT = 5*1024*1024
MID = re.compile(r'<[^<>\s]{4,230}>')
MAILER = re.compile(r'^(mailer-daemon|postmaster)@', re.I)
subject_key = re.compile(r'^(?:(?:re|fw|fwd):\s*)+',re.I)


def match_message(msg, refs, contacts, expected):
    sender=parseaddr(str(msg.get('From','')))[1].lower()
    subject=subject_key.sub('',str(msg.get('Subject',''))).strip().lower()
    ancestry=MID.findall(str(msg.get('In-Reply-To',''))+' '+str(msg.get('References','')))
    bounced=False
    if MAILER.match(sender) or msg.get_content_type()=='multipart/report':
        for part in msg.walk():
            if part.get_content_type()=='message/rfc822' and isinstance(part.get_payload(),list):
                ancestry+=MID.findall(str(part.get_payload()[0].get('Message-ID','')))
        bounced=True
    related={refs[mid] for mid in ancestry if mid in refs}
    if len(related)==1:
        return (related.pop(), sender, bounced, ancestry)
    # Never bind unrelated mailbox traffic on domain alone. This also avoids collisions between gateway brands.
    if subject in expected and sender in contacts and len(contacts[sender])==1 and not bounced:
        return (contacts[sender][0], sender, False, ancestry)
    return None


def record(data, refs, contacts, expected, fallback):
    msg=BytesParser(policy=policy.default).parsebytes(data)
    found=match_message(msg,refs,contacts,expected)
    if not found:
        return None
    provider,sender,bounced,ancestry=found
    mid=MID.search(str(msg.get('Message-ID','')))
    stamp=fallback
    try:
        dt=parsedate_to_datetime(str(msg.get('Date','')))
        if dt and dt.tzinfo:
            stamp=dt.astimezone(datetime.timezone.utc).isoformat()
    except (TypeError, ValueError, OverflowError): pass
    body=msg.get_body(preferencelist=('plain',))
    try:
        body_text=body.get_content()[:16000] if body else ''
    except (LookupError, UnicodeError): body_text=''
    # Remove quoted prior correspondence so the original inquiry does not classify as a quote.
    body_text=re.split(r'(?im)^On .{0,220} wrote:\s*$|^[- ]{2,}Original Message',body_text,maxsplit=1)[0]
    body_text='\n'.join(line for line in body_text.splitlines() if not line.lstrip().startswith('>'))
    attachments=[]
    for part in msg.iter_attachments():
        if len(attachments)>=12: break
        name=str(part.get_filename() or 'attachment')[:180]
        payload=part.get_payload(decode=True)
        if payload is None: continue
        attachments.append(dict(name=name,mime=part.get_content_type(),digest=hashlib.sha256(payload).hexdigest(),
            size=len(payload),data=base64.b64encode(payload).decode() if len(payload)<=MAX_ATTACHMENT else None))
    return dict(provider=provider,sender=sender,bounced=bounced,ancestry=ancestry[:20],
        message_id=mid.group() if mid else '<no-id-'+hashlib.sha256(data).hexdigest()+'@4dfw.biz>',
        subject=str(msg.get('Subject') or '(no subject)')[:260],date=stamp,text=body_text,
        attachments=attachments, raw=base64.b64encode(data).decode(),
        automatic=str(msg.get('Auto-Submitted','no')).lower()!='no')


def main():
    config=json.load(sys.stdin)
    refs=config['references']
    contacts=config['contacts']
    expected=set(config['subjects'])
    processed=set(config['processed'])
    box=Path.home()/'mail/4dfw.biz/gabe'
    files=[]
    for folder in ('new','cur','.Spam/new','.Spam/cur','.Junk/new','.Junk/cur'):
        directory=box/folder
        if directory.is_dir():
            for file in directory.iterdir():
                try:
                    st=file.stat()
                    if file.is_file() and not file.is_symlink() and st.st_mtime>=config['after'] and st.st_size<=MAX_MESSAGE:
                        files.append((st.st_mtime,file))
                except OSError: pass
    emitted=set()
    for mtime,file in sorted(files,key=lambda x:x[0],reverse=True):
        if len(emitted)>=config['cap']: break
        try:
            with file.open('rb') as stream:
                header=BytesParser(policy=policy.default).parsebytes(stream.read(32768),headersonly=True)
            if str(header.get('Message-ID','')) in processed: continue
            data=file.read_bytes()
            r=record(data,refs,contacts,expected,datetime.datetime.fromtimestamp(mtime,datetime.timezone.utc).isoformat())
            if r and r['message_id'] not in emitted and r['message_id'] not in processed:
                emitted.add(r['message_id'])
                print(json.dumps(r),flush=True)
        except (OSError,ValueError,UnicodeError): continue


if __name__=='__main__':
    main()
