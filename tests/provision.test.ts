import { describe, expect, test } from 'bun:test'
import { deviceIdentity, parseProvisioning } from '../server/lib/provision'

describe('router provisioning', () => {
  test('generates a stable virtual device identity', () => {
    expect(deviceIdentity('rig')).toEqual({
      mac: '00:00:e2:f2:01:00',
      uuid: '00000000-0000-1000-8000-0000E2F20100',
    })
  })

  test('reads nested Jio parameters without leaking credentials in errors', () => {
    const xml = '<wap-provisioningdoc><characteristic><parm name="USERNAME" value="+911234@ims.example"/><parm name="UserPwd" value="sample-secret"/><parm name="REALM" value="ims.example"/><parm name="msisdn" value="1234"/></characteristic></wap-provisioningdoc>'
    expect(parseProvisioning(xml, '192.0.2.1', '00:00:00:00:00:01', 'fallback')).toEqual({
      username: '+911234@ims.example', password: 'sample-secret', realm: 'ims.example',
      homeDomain: '', msisdn: '1234', virtualMac: '00:00:00:00:00:01',
      instanceUuid: 'fallback', proxyHost: '192.0.2.1',
    })
    expect(() => parseProvisioning('<root/>', '192.0.2.1', '', '')).toThrow('Router did not return a SIP username and password')
  })
})
