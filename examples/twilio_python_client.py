import os

from twilio.rest import Client


if __name__ == '__main__':
    required = ('VOICE_API_URL', 'TWILIO_AUTH_TOKEN', 'TO_NUMBER', 'FROM_NUMBER')
    missing = [name for name in required if not os.environ.get(name)]
    if missing:
        raise SystemExit(f'Set {", ".join(missing)} before running this example')

    client = Client(os.environ.get('TWILIO_ACCOUNT_SID', 'AC_LOCAL'), os.environ['TWILIO_AUTH_TOKEN'])
    client.api.base_url = os.environ['VOICE_API_URL'].rstrip('/')

    call = client.calls.create(
        to=os.environ['TO_NUMBER'],
        from_=os.environ['FROM_NUMBER'],
        twiml='<Response><Pause length="2"/><Hangup/></Response>',
    )
    print(call.sid, call.status)
