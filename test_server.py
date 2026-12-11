import threading
import unittest
from urllib.request import urlopen, Request
from urllib.error import HTTPError
import server

class TestServer(unittest.TestCase):
    def setUp(self):
        self.s = server.Server(('127.0.0.1', 0), server.Handler, probe=lambda: {'Google': 19, 'Cloudflare': None})
        self.url = f'http://127.0.0.1:{self.s.port}'
        self.t = threading.Thread(target=self.s.serve_forever)
        self.t.start()
    def tearDown(self):
        self.s.shutdown()
        self.s.server_close()
        self.t.join()
    def get(self, path, headers=None, method='GET'):
        with urlopen(Request(self.url+path, headers=headers or {}, method=method), timeout=5) as response:
            return response.status, response.read()
    def assert_code(self, expected, *a, **k):
        with self.assertRaises(HTTPError) as ctx: self.get(*a, **k)
        self.assertEqual(expected, ctx.exception.code)
    def test_assets_and_probes(self):
        self.assertIn('家庭 Wi-Fi 体检'.encode(),self.get('/')[1])
        self.assertEqual(self.get('/api/ping'), (204,b''))
        p=self.get('/api/download')[1]
        self.assertEqual(len(p),512*1024)
        self.assertEqual(p,self.get('/api/download?bypass=1')[1])
        self.assertIn(b'"phoneUrl": null', self.get('/api/config')[1])
    def test_foreign_host_and_origin(self):
        self.assert_code(403,'/',{'Host':'untrusted.invalid'})
        self.assert_code(403,'/api/download',{'Origin':'https://untrusted.invalid'})
        self.assert_code(403,'/api/ping',{'Sec-Fetch-Site':'cross-site'})
    def test_only_fixed_opt_in_post(self):
        self.assert_code(404,'/api/internet')
        self.assert_code(403,'/api/internet',method='POST')
        self.assert_code(404,'/api/internet?url=http://127.0.0.1',{'X-Wifi-Check':'1'},method='POST')
        self.assertIn(b'"Google": 19',self.get('/api/internet',{'X-Wifi-Check':'1'},method='POST')[1])
        self.assert_code(429,'/api/internet',{'X-Wifi-Check':'1'},method='POST')
    def test_qr(self):
        self.s.lan_ip='192.168.1.23'
        self.assertIn(b'192.168.1.23',self.get('/api/config')[1])
        self.assertIn(b'<svg',self.get('/qr.svg')[1])
    def test_private_addresses(self):
        self.assertEqual(server.private_ipv4('192.168.3.15'),'192.168.3.15')
        for bad in ['127.0.0.1','8.8.8.8','0.0.0.0','::1']:
            with self.assertRaises(Exception): server.private_ipv4(bad)
    def test_fixed_targets_and_missing(self):
        self.assertEqual(server.fetch_internet(lambda u: 12 if u==server.TARGETS[0] else None),{'Google':12,'Cloudflare':None})

if __name__=='__main__': unittest.main()
