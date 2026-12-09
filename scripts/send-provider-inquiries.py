"""Send individually verified, prewritten nonbinding inquiries using the cPanel MTA."""
import datetime
import email.message
import email.policy
import email.utils
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys

mailbox = 'gabe@4dfw.biz'
private_root = Path.home() / 'private' / 'laundrocat-provider-outreach'
email_address = re.compile(r'^[A-Za-z0-9._%+\-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$')


def append_event(ledger, event):
    with ledger.open('a') as stream:
        stream.write(json.dumps(event) + '\n')
        stream.flush()
        os.fsync(stream.fileno())


def timestamp():
    return datetime.datetime.now(datetime.timezone.utc).isoformat()


def main():
    requests = json.load(sys.stdin)
    os.umask(0o077)
    private_root.mkdir(parents=True, exist_ok=True)
    sent = private_root / 'outbound'
    sent.mkdir(exist_ok=True)
    ledger = private_root / 'outreach.jsonl'
    with (private_root / 'send.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        events = [json.loads(line) for line in ledger.read_text().splitlines()] if ledger.exists() else []
        existing = {e['message_id']: e for e in events}
        for target in requests:
            recipient = target['recipient']
            if not email_address.fullmatch(recipient) or not target['source'].startswith('https://'):
                raise ValueError('Recipient lacks a verified public route.')
            key = target['campaign'] + ':' + target['slug']
            mid = '<lc-partner-' + hashlib.sha256(key.encode()).hexdigest()[:24] + '@4dfw.biz>'
            if mid in existing and existing[mid]['status'] != 'confirmed_not_submitted':
                print(json.dumps({k:existing[mid][k] for k in ('slug','recipient','message_id','status')}), flush=True)
                continue
            msg = email.message.EmailMessage(policy=email.policy.SMTP)
            msg['From'] = f'Gabe Chambers <{mailbox}>'
            msg['To'] = recipient
            msg['Reply-To'] = mailbox
            msg['Subject'] = target['subject']
            msg['Message-ID'] = mid
            if target.get('reply_to'):
                msg['In-Reply-To'] = target['reply_to']
                msg['References'] = target['reply_to']
            msg['Date'] = email.utils.formatdate(localtime=False, usegmt=True)
            msg.set_content(target['body'])
            file = sent / (mid[1:-1]+'.eml')
            file.write_bytes(msg.as_bytes())
            event = {k: target[k] for k in ('campaign','slug','recipient','source','subject')}
            event.update(message_id=mid, at=timestamp(), status='sending', file=str(file))
            append_event(ledger,event)
            existing[mid] = event
            try:
                outcome = subprocess.run(['/usr/sbin/sendmail','-i','-f',mailbox,'-t'],
                                         input=msg.as_bytes(), stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=20, check=False)
                event.update(status='accepted' if outcome.returncode == 0 else 'failed', at=timestamp(), exit_code=outcome.returncode)
            except subprocess.TimeoutExpired:
                event.update(status='uncertain', at=timestamp())
            append_event(ledger,event)
            print(json.dumps({k:event[k] for k in ('slug','recipient','message_id','status')}),flush=True)


if __name__ == '__main__':
    main()
