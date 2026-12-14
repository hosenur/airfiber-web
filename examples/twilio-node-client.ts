import twilio from 'twilio'

const { VOICE_API_URL, TWILIO_AUTH_TOKEN, TWILIO_ACCOUNT_SID = 'AC_LOCAL', TO_NUMBER, FROM_NUMBER } = process.env

if (!VOICE_API_URL || !TWILIO_AUTH_TOKEN || !TO_NUMBER || !FROM_NUMBER) {
  throw new Error('Set VOICE_API_URL, TWILIO_AUTH_TOKEN, TO_NUMBER, and FROM_NUMBER before running this example')
}

const client = twilio(TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN)
client.api.baseUrl = VOICE_API_URL.replace(/\/+$/, '')

const call = await client.calls.create({
  to: TO_NUMBER,
  from: FROM_NUMBER,
  twiml: '<Response><Pause length="2"/><Hangup/></Response>',
})

console.log(call.sid, call.status)
