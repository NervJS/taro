const { delay } = require('./utils')

describe('cookie', () => {
  const runtime = require('../../dist/runtime')

  const cookie = new runtime.Cookie()
  const url1 = 'http://sub.taro.com/p/a/t/h?query=string#hash'
  const url2 = 'http://xxx.sub.taro.com/p/a/t/h?query=string#hash'
  const url3 = 'http://sub2.taro.com/p/a/t/h?query=string#hash'
  const url4 = 'https://sub.taro.com/p/a/t/h?query=string#hash'

  it('key-value', () => {
    cookie.setCookie('aaa=bbb', url1)
    expect(cookie.getCookie(url1)).toBe('aaa=bbb')
    cookie.setCookie('ccc=ddd\nasdf', url1)
    cookie.setCookie('eee=fff;asdf', url1)
    cookie.setCookie('ggg=;asdf', url1)
    cookie.setCookie('hhh\n=;asdf', url1)
    expect(cookie.getCookie(url1)).toBe('aaa=bbb; ccc=ddd; eee=fff; ggg=')
    cookie.setCookie('aaa=abc', url1)
    cookie.setCookie('ccc=cba\nasdf', url1)
    expect(cookie.getCookie(url1)).toBe('aaa=abc; ccc=cba; eee=fff; ggg=')
  })

  it('maxAge', async () => {
    cookie.setCookie('aaa=bbb; max-age=1', url1)
    await delay(1001)
    expect(cookie.getCookie(url1)).toBe('ccc=cba; eee=fff; ggg=')
    cookie.setCookie('ccc=ddd; max-age=-10', url1)
    expect(cookie.getCookie(url1)).toBe('eee=fff; ggg=')
    cookie.setCookie('eee=fff; max-age=', url1)
    expect(cookie.getCookie(url1)).toBe('eee=fff; ggg=')
    cookie.setCookie('eee=fff; max-age=abc', url1)
    expect(cookie.getCookie(url1)).toBe('eee=fff; ggg=')
  })

  it('expires', async () => {
    cookie.setCookie(`eee=fff; expires=${new Date(Date.now()).toUTCString()}`, url1)
    expect(cookie.getCookie(url1)).toBe('ggg=')
    cookie.setCookie(`ggg=fff; expires=${new Date(Date.now() + 1000).toUTCString()}`, url1)
    expect(cookie.getCookie(url1)).toBe('ggg=fff')
    await delay(1001)
    expect(cookie.getCookie(url1)).toBe('')
  })

  it('max-age 优先于 expires', async () => {
    cookie.setCookie(`aaa=bbb; max-age=1000; expires=${new Date(Date.now()).toUTCString()}`, url1)
    expect(cookie.getCookie(url1)).toBe('aaa=bbb')
    cookie.setCookie(`aaa=bbb; max-age=0; expires=${new Date(Date.now() + 1000 * 1000).toUTCString()}`, url1)
    expect(cookie.getCookie(url1)).toBe('')
  })

  it('domain', async () => {
    cookie.setCookie('aaa=bbb; domain=taro.com', url1)
    cookie.setCookie('abc=cba; domain=sub.taro.com', url1)
    expect(cookie.getCookie(url1)).toBe('aaa=bbb; abc=cba')
    cookie.setCookie('ccc=ddd; domain=xxx.sub.taro.com', url1) // 不符合 domain，不写入 cookie
    expect(cookie.getCookie(url1)).toBe('aaa=bbb; abc=cba')
    cookie.setCookie('eee=fff; domain=xxx.sub.taro.com', url2)
    cookie.setCookie('ggg=; domain=sub2.taro.com', url3)
    expect(cookie.getCookie(url1)).toBe('aaa=bbb; abc=cba')
    expect(cookie.getCookie(url2)).toBe('aaa=bbb; abc=cba; eee=fff')
    expect(cookie.getCookie(url3)).toBe('aaa=bbb; ggg=')
  })

  it('path', async () => {
    cookie.setCookie('eee=fff; path=/p/a/t/x', url1)
    expect(cookie.getCookie(url1)).toBe('aaa=bbb; abc=cba')
    cookie.setCookie('ggg=hhh; path=/p/a/t', url1)
    expect(cookie.getCookie(url1)).toBe('aaa=bbb; abc=cba; ggg=hhh')
    cookie.setCookie('iii=jjj; path=/p/a/x', url1)
    expect(cookie.getCookie(url1)).toBe('aaa=bbb; abc=cba; ggg=hhh')
    cookie.setCookie('kkk=lll; path=/p/a', url1)
    expect(cookie.getCookie(url1)).toBe('aaa=bbb; abc=cba; ggg=hhh; kkk=lll')
  })

  it('secure', async () => {
    cookie.setCookie('mmm=nnn; secure', url1)
    expect(cookie.getCookie(url1)).toBe('aaa=bbb; abc=cba; ggg=hhh; kkk=lll')
    expect(cookie.getCookie(url4)).toBe('aaa=bbb; abc=cba; ggg=hhh; kkk=lll; mmm=nnn')
  })

  it('httpOnly', async () => {
    cookie.setCookie('ooo=ppp; httpOnly', url1)
    expect(cookie.getCookie(url1)).toBe('aaa=bbb; abc=cba; ggg=hhh; kkk=lll; ooo=ppp')
    expect(cookie.getCookie(url4)).toBe('aaa=bbb; abc=cba; ggg=hhh; kkk=lll; mmm=nnn')
  })

  it('domain 匹配时忽略端口', () => {
    const portCookie = new runtime.Cookie()
    const localUrl = 'http://localhost:10086/p/a/t/h'
    const subUrl = 'http://sub.taro.com:8080/p/a/t/h'

    portCookie.setCookie('aaa=bbb; domain=localhost', localUrl)
    expect(portCookie.getCookie(localUrl)).toBe('aaa=bbb')
    expect(portCookie.getCookie('http://localhost:8080/p/a/t/h')).toBe('aaa=bbb')

    portCookie.setCookie('ccc=ddd; domain=taro.com', subUrl)
    expect(portCookie.getCookie(subUrl)).toBe('ccc=ddd')
    expect(portCookie.getCookie('http://sub.taro.com/p/a/t/h')).toBe('ccc=ddd')

    // 不带 domain 时仍按 host（含端口）存储
    portCookie.setCookie('eee=fff', localUrl)
    expect(portCookie.getCookie(localUrl)).toBe('aaa=bbb; eee=fff')
    expect(portCookie.getCookie('http://localhost:8080/p/a/t/h')).toBe('aaa=bbb')
  })

  it('host-only cookie 不发送给子域名', () => {
    const hostOnlyCookie = new runtime.Cookie()

    hostOnlyCookie.setCookie('aaa=bbb', 'http://taro.com/p')
    hostOnlyCookie.setCookie('ccc=ddd; domain=taro.com', 'http://taro.com/p')
    expect(hostOnlyCookie.getCookie('http://taro.com/p')).toBe('aaa=bbb; ccc=ddd')
    expect(hostOnlyCookie.getCookie('http://sub.taro.com/p')).toBe('ccc=ddd')
    expect(hostOnlyCookie.getCookie('http://sub.taro.com:8080/p')).toBe('ccc=ddd')

    // 序列化后恢复仍保留 host-only 标记
    const restoredCookie = new runtime.Cookie()
    restoredCookie.deserialize(hostOnlyCookie.serialize())
    expect(restoredCookie.getCookie('http://taro.com/p')).toBe('aaa=bbb; ccc=ddd')
    expect(restoredCookie.getCookie('http://sub.taro.com/p')).toBe('ccc=ddd')
  })

  it('旧版本存储的 cookie（无 hostOnly 标记）沿用原来的匹配规则', () => {
    const legacyCookie = new runtime.Cookie()
    const createTime = Date.now()
    const item = (key, domain) => ({
      key,
      value: key,
      path: '/',
      domain,
      expires: null,
      maxAge: null,
      secure: false,
      httpOnly: false,
      createTime,
    })

    legacyCookie.deserialize(JSON.stringify({
      'taro.com': { '/': { aaa: item('aaa', 'taro.com') } },
      'taro.com:8080': { '/': { bbb: item('bbb', 'taro.com:8080') } },
    }))

    expect(legacyCookie.getCookie('http://taro.com/p')).toBe('aaa=aaa')
    expect(legacyCookie.getCookie('http://sub.taro.com/p')).toBe('aaa=aaa')
    expect(legacyCookie.getCookie('http://taro.com:8080/p')).toBe('bbb=bbb')
    expect(legacyCookie.getCookie('http://sub.taro.com:8080/p')).toBe('bbb=bbb')
    expect(legacyCookie.getCookie('http://taro.com:9090/p')).toBe('')
  })

  it('domain 属性带端口时按原来的规则匹配', () => {
    const portDomainCookie = new runtime.Cookie()

    portDomainCookie.setCookie('aaa=bbb; domain=taro.com:8080', 'http://taro.com:8080/p')
    portDomainCookie.setCookie('ccc=ddd; domain=taro.com:8080', 'http://sub.taro.com:8080/p')
    expect(portDomainCookie.getCookie('http://taro.com:8080/p')).toBe('aaa=bbb; ccc=ddd')
    expect(portDomainCookie.getCookie('http://sub.taro.com:8080/p')).toBe('aaa=bbb; ccc=ddd')
    expect(portDomainCookie.getCookie('http://taro.com/p')).toBe('')
    expect(portDomainCookie.getCookie('http://sub.taro.com:9090/p')).toBe('')
  })

  it('带端口的 IPv4 地址不应按后缀匹配 Domain', () => {
    const ipCookie = new runtime.Cookie()
    const url = 'http://192.0.2.1:8080/'

    ipCookie.setCookie('aaa=bbb; domain=0.2.1', url)
    ipCookie.setCookie('ccc=ddd; domain=0.2.1:8080', url)
    expect(ipCookie.getCookie(url)).toBe('')
  })

  it('不带端口的 IPv4 地址不应按后缀匹配 Domain', () => {
    const ipCookie = new runtime.Cookie()
    const url = 'http://192.0.2.1/'

    ipCookie.setCookie('aaa=bbb; domain=0.2.1', url)
    expect(ipCookie.getCookie(url)).toBe('')
  })

  it('IPv4 地址可以完整匹配 Domain', () => {
    const ipCookie = new runtime.Cookie()
    const url = 'http://192.0.2.1:8080/'

    ipCookie.setCookie('aaa=bbb; domain=192.0.2.1', url)
    expect(ipCookie.getCookie(url)).toBe('aaa=bbb')
    expect(ipCookie.getCookie('http://192.0.2.1/')).toBe('aaa=bbb')
    expect(ipCookie.getCookie('http://192.0.2.2:8080/')).toBe('')
  })

  it('旧版本存储的 cookie 在 IPv4 地址下沿用原来的匹配规则', () => {
    const legacyCookie = new runtime.Cookie()
    const item = {
      key: 'aaa',
      value: 'bbb',
      path: '/',
      domain: '0.2.1',
      expires: null,
      maxAge: null,
      secure: false,
      httpOnly: false,
      createTime: Date.now(),
    }

    legacyCookie.deserialize(JSON.stringify({ '0.2.1': { '/': { aaa: item } } }))
    expect(legacyCookie.getCookie('http://192.0.2.1/')).toBe('aaa=bbb')
    expect(legacyCookie.getCookie('http://192.0.2.1:8080/')).toBe('')
  })
})
