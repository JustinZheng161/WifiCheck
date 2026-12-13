"""Loopback-only browser smoke with a complete run and a sparse download fixture."""
import json
import os
from pathlib import Path
import sys
import threading
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import server


class FixtureHandler(server.Handler):
    def do_GET(self):
        if self.server.short_fixture and self.path == '/api/download':
            self.server.downloads += 1
            if self.server.downloads > 2:
                self.send(200, b'truncated local fixture')
                return
        super().do_GET()


def browser_run(browser, sparse):
    def no_probe():
        raise AssertionError('WAN probe unexpectedly called')
    with server.Server(('127.0.0.1', 0), FixtureHandler, probe=no_probe) as srv:
        srv.short_fixture, srv.downloads = sparse, 0
        loop = threading.Thread(target=srv.serve_forever)
        loop.start()
        url = f'http://127.0.0.1:{srv.port}'
        width, height = (390, 844) if sparse else (1280, 900)
        try:
            ctx = browser.new_context(viewport={'width': width, 'height': height}, accept_downloads=True)
            ctx.route("**/*", lambda route: route.continue_()
                      if route.request.url.startswith(url + "/") else route.abort())
            page = ctx.new_page()
            req = []
            page.on('request', lambda item: req.append((item.method, item.url)))
            page.goto(url)
            assert page.title().startswith('家庭 Wi-Fi 体检')
            assert not page.locator('#internet').is_checked()
            page.wait_for_function("document.querySelector('#readiness').textContent === '本机试用'")
            assert '这次只能测到本机' in page.locator('#connection-help').text_content()
            assert not page.locator('#pairing').is_visible()
            page.keyboard.press('Tab')
            assert page.locator(':focus').text_content() == '跳到测量'
            page.keyboard.press('Enter')
            assert page.locator(':focus').get_attribute('id') == 'measure-title'
            assert page.evaluate('median([100,120,260,400])') == 190
            assert page.evaluate('median([100,120,260])') == 120
            page.locator('#room').fill('书房')
            page.locator('#room').press('Enter')
            assert page.locator('#progress').is_visible()
            page.locator('.card h3').wait_for(timeout=28000)
            summary = page.locator('#status').text_content()
            data = page.evaluate("JSON.parse(localStorage.getItem('wifi-check-v1'))")
            assert len(data) == 1
            result = data[0]
            assert result['room'] == '书房' and result['attempts'] >= 3
            assert result['loss'] == 0 and 0 < result['p50'] <= result['p90']
            assert result['internet'] is False and result['wan'] == {}
            if sparse:
                assert result['downloadSamples'] == 2 < result['downloadAttempts']
                assert result['mbps'] is None and '未估算吞吐' in summary
                assert page.locator('.card .chip').text_content() == '最新 · 下载样本不足'
                assert '未估算' in page.locator('.card dd').nth(2).text_content()
                assert '暂不进行吞吐对比' in page.locator('#finding').text_content()
            else:
                assert page.locator('.card .chip').text_content() == '最新 · 已测量'
                assert 'Mbps' in page.locator('.card dd').nth(2).text_content()
                assert result['downloadSamples'] == result['downloadAttempts'] >= 3
                assert result['mbps'] > 0 and '未估算吞吐' not in summary
            with page.expect_download() as download:
                page.locator('#export').click()
            assert json.loads(Path(download.value.path()).read_text())['records'] == data
            page.reload()
            assert '书房' in page.locator('.card h3').text_content()
            assert page.evaluate('document.documentElement.scrollWidth === innerWidth')
            assert all(method == 'GET' and urlsplit(uri).netloc == urlsplit(url).netloc for method, uri in req)
            print(f'Chromium {browser.version} {width}x{height}, sparse={sparse}, '
                  f'HTTP={result["attempts"]}, download={result["downloadSamples"]}/{result["downloadAttempts"]}, '
                  f'throughput_reported={result["mbps"] is not None}', flush=True)
            ctx.close()
        finally:
            srv.shutdown()
            loop.join()


if __name__ == '__main__':
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=os.environ.get('WIFI_CHROMIUM'),
                                             args=['--disable-background-networking'])
        browser_run(browser, False)
        browser_run(browser, True)
        browser.close()
