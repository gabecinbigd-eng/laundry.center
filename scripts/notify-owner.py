"""Send a single reviewed Laundry.center update to the configured owner alias."""
import json
import os
import re
import smtplib
import socket
import ssl
import sys
from email.message import EmailMessage
from email.utils import formatdate, make_msgid
from pathlib import Path

os.umask(0o077)
directory = Path.home() / 'private/laundry-center-agents'
actors = dict(pm='Sam', pdm='John', sec='Bruce', po='Maria', ba='Mike', dev='Tom', qa='Vicki', ops='Sarah')
role, reference = sys.argv[1:]
name = actors[role]
if not re.fullmatch(r'LC-[A-Za-z0-9-]{1,70}', reference):
    raise ValueError('Invalid reference')
body = sys.stdin.read(4001).strip()
if not body or len(body) > 4000 or re.search(r'(?i)password|bearer |private key|token=|secret=', body):
    raise ValueError('Use a short redacted update')
outbox = directory / 'notifications'
outbox.mkdir(mode=0o700, exist_ok=True)
record = outbox / (role + '-' + reference)
msg = EmailMessage()
msg['From'] = name + ' | Laundry.center AI Team <' + name.lower() + '@laundry.center>'
msg['To'] = 'owner@laundry.center'
msg['Date'] = formatdate(localtime=True)
msg['Message-ID'] = make_msgid(domain='laundry.center')
msg['Subject'] = '[Laundry.center] ' + reference + ' | ' + name
msg.set_content(body + '\n\n' + name + ' | Laundry.center AI Product Team')
with smtplib.SMTP_SSL(socket.getfqdn(), 465, timeout=15, context=ssl.create_default_context()) as smtp:
    smtp.login(name.lower()+'@laundry.center', (directory / 'mail' / name.lower()).read_text().strip())
    try:
        with record.open('x') as f:
            json.dump(dict(id=msg['Message-ID'], date=msg['Date'], state='pending'), f)
    except FileExistsError:
        sys.exit('Already attempted. Check delivery before retrying.')
    if smtp.send_message(msg):
        sys.exit('Recipient refused')
    with record.open('a') as f:
        f.write('\n' + json.dumps(dict(state='accepted')))
    print(reference, 'SMTP accepted')
