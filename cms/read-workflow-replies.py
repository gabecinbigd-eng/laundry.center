"""Extract replies to known CMS messages from the configured cPanel Maildir."""
import email.policy
from email.parser import BytesParser
import hashlib
import json
import pathlib
import re
import sys

known = set(json.load(sys.stdin))
message_id = re.compile(r'<[^<>\s]{4,230}>')
mailbox = pathlib.Path.home() / 'mail' / '4dfw.biz' / 'gabe'
for folder in ('new', 'cur', '.Junk/new', '.Junk/cur'):
    directory = mailbox / folder
    if not directory.is_dir():
        continue
    for file in directory.iterdir():
        try:
            if file.is_symlink() or not file.is_file() or file.stat().st_size > 2 * 1024 * 1024:
                continue
            with file.open('rb') as stream:
                header = BytesParser(policy=email.policy.default).parsebytes(stream.read(32768), headersonly=True)
            hits = [ref for ref in message_id.findall(str(header.get('In-Reply-To',''))+' '+str(header.get('References',''))) if ref in known]
            if not hits:
                continue
            raw = file.read_bytes()
            msg = BytesParser(policy=email.policy.default).parsebytes(raw)
            part = msg.get_body(preferencelist=('plain',))
            body = part.get_content()[:4000] if part else ''
            body = '\n'.join(line for line in body.splitlines() if not line.startswith('>'))
            mid = message_id.search(str(msg.get('Message-ID','')))
            print(json.dumps(dict(ref=hits[0], id=mid.group() if mid else hashlib.sha256(raw).hexdigest(), body=body,
                                  subject=str(msg.get('Subject',''))[:240], sender=str(msg.get('From',''))[:254])))
        except (OSError, LookupError, ValueError, UnicodeError):
            continue
