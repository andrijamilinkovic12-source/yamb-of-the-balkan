'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { fork } = require('node:child_process');
const { chromium } = require(process.env.YAMB_PLAYWRIGHT_PATH || 'playwright');
const output = path.resolve(__dirname, '../tmp/global-chat-send-qa');
const server = fork(path.join(__dirname, 'serve-global-chat-activity-qa.cjs'), {
    env: { ...process.env, CHAT_QA_PORT: '0' }, stdio: ['ignore', 'ignore', 'inherit', 'ipc']
});

async function checkKeyboardLayouts(page) {
    const themes = await page.locator('#qa-theme option').evaluateAll(options => options.map(option => option.value));
    const input = page.locator('#global-chat-input');
    const message = 'Ko je za jos jednu partiju veceras? Mozemo da pocnemo cim zavrsimo ovaj krug. '.repeat(8);
    const failures = [];
    for (const [width, height, visible, top] of [[320, 568, 276, 0], [360, 780, 380, 64], [430, 932, 480, 0]]) {
        await page.setViewportSize({ width, height });
        // Mobile keyboards may shrink and pan the visual viewport without changing CSS dvh.
        await page.evaluate(({ visible, top }) => {
            const body = document.getElementById('global-chat-body');
            body.scrollTop = body.scrollHeight;
            Object.defineProperties(visualViewport, {
                height: { value: visible, configurable: true },
                offsetTop: { value: top, configurable: true }
            });
            visualViewport.dispatchEvent(new Event('resize'));
        }, { visible, top });
        assert(await page.locator('#global-chat-body').evaluate(body =>
            body.scrollHeight - body.scrollTop - body.clientHeight <= 2), 'Opening the keyboard keeps the latest message in view');
        for (const theme of themes) {
            await page.evaluate(theme => {
                applyQaTheme(theme);
                document.querySelector('.global-chat-shell').getAnimations().forEach(animation => animation.finish());
            }, theme);
            await input.fill('');
            assert.equal(await input.evaluate(element => element.rows), 1);
            let length = 0;
            for (const size of [170, 200, 550]) {
                await page.keyboard.insertText(message.slice(length, size));
                length = size;
                const layout = await input.evaluate(element => {
                    const rect = selector => document.querySelector(selector).getBoundingClientRect();
                    const shell = rect('.global-chat-shell');
                    const body = rect('#global-chat-body');
                    const field = element.getBoundingClientRect();
                    const send = rect('#btn-global-send');
                    const count = rect('#global-chat-char-count');
                    const bottom = Math.min(shell.bottom, visualViewport.offsetTop + visualViewport.height);
                    return {
                        frame: shell.top >= visualViewport.offsetTop - 1 && shell.bottom <= bottom + 1,
                        history: body.height >= 44 && body.bottom <= field.top,
                        draft: element.rows >= 3 && element.rows <= 5 && field.right < send.left && field.bottom <= bottom,
                        wrapped: element.scrollWidth <= element.clientWidth + 1,
                        lastLine: element.scrollHeight - element.scrollTop - element.clientHeight <= 1,
                        button: send.width >= 44 && send.height >= 44 && send.right <= shell.right && send.bottom <= bottom,
                        counter: count.top >= field.bottom && count.bottom <= bottom &&
                            document.querySelector('#global-chat-char-count').textContent === element.value.length + '/550'
                    };
                });
                const issues = Object.keys(layout).filter(key => !layout[key]);
                if (issues.length) failures.push(`${theme}/${width}/${size}: ${issues.join(', ')}`);
                if (size === 200 && (theme === 'dark' || width === 360)) {
                    await page.screenshot({ path: path.join(output, `${theme}-keyboard-${width}.png`),
                        clip: { x: 0, y: top, width, height: visible } });
                }
            }
            assert.equal(await input.inputValue(), message.slice(0, 550));
        }
        if (width === 320) {
            await input.press('Control+Home');
            await input.press('ArrowDown');
            const [position, scroll] = await input.evaluate(element => [element.selectionStart, element.scrollTop]);
            await page.locator('#global-chat-body').evaluate(body => { body.scrollTop = 0; });
            await input.press('Delete');
            await page.keyboard.insertText('A');
            assert.equal(await input.evaluate(element => element.selectionStart), position + 1);
            assert.equal(await input.evaluate(element => element.scrollTop), scroll, 'Editing near the start keeps the selected row in view');
            assert.equal(await page.locator('#global-chat-body').evaluate(body => body.scrollTop), 0, 'Preserve older history while typing');
            await input.press('Control+End');
            await input.press('Backspace');
            await input.pressSequentially('Z');
            assert((await input.inputValue()).endsWith('Z'));
        }
        const draft = await input.inputValue();
        await page.evaluate(() => {
            delete visualViewport.height;
            delete visualViewport.offsetTop;
            visualViewport.dispatchEvent(new Event('resize'));
        });
        assert.equal(await input.inputValue(), draft);
        assert.equal(await input.evaluate(element => element.rows), 5, 'Long draft grows back when the keyboard closes');
    }
    assert.deepEqual(failures, [], 'Long drafts must fit above the keyboard in every theme');
}

async function main() {
    let browser;
    try {
        const { port } = await new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(Error('Fixture startup timeout')), 10000);
            server.once('message', data => { clearTimeout(timer); resolve(data); });
            server.once('exit', code => { clearTimeout(timer); reject(Error(`Fixture exited: ${code}`)); });
        });
        const base = `http://127.0.0.1:${port}`;
        browser = await chromium.launch({ headless: true, ...(process.env.YAMB_CHROMIUM ? { executablePath: process.env.YAMB_CHROMIUM } : {}) });
        const context = await browser.newContext({ viewport: { width: 360, height: 780 } });
        await context.route('**/*', route => route.request().url().startsWith(base + '/') ? route.continue() : route.abort());
        const page = await context.newPage();
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.goto(`${base}/?client=alice`);
        await page.waitForFunction(() => app.globalChat.activityLoaded);
        await page.evaluate(() => app.globalChat.open());
        await page.waitForFunction(() => app.globalChat.historyReady);
        const config = fs.readFileSync(path.join(__dirname, '../www/config.js'), 'utf8');
        await page.addScriptTag({ content: config.slice(config.indexOf('const YambSecurity ='), config.indexOf('const SHOP_DATA =')) });

        await page.evaluate(() => {
            window.realEmit = app.socket.emit;
            window.postCount = 0;
            app.socket.emit = function (event, ...args) {
                if (event !== 'global_chat_msg') return realEmit.call(this, event, ...args);
                window.postCount++;
                window.releasePost = () => realEmit.call(this, event, ...args);
                return this;
            };
        });
        await page.locator('#global-chat-input').fill('Confirmed <img src=x onerror="window.badChat=true">');
        await page.locator('#btn-global-send').click();
        assert.equal(await page.locator('#btn-global-send').isDisabled(), true);
        assert.equal(await page.locator('#global-chat-input').getAttribute('readonly'), '');
        assert((await page.locator('#global-chat-input').inputValue()).startsWith('Confirmed'));
        await page.evaluate(() => app.globalChat.send());
        assert.equal(await page.evaluate(() => postCount), 1);
        await page.evaluate(() => { releasePost(); app.socket.emit = realEmit; });
        await page.waitForFunction(() => !app.globalChat.mutationPending);
        assert.equal(await page.locator('#global-chat-input').inputValue(), '');
        assert.equal(await page.locator('.msg-outgoing').count(), 1);
        assert.equal(await page.locator('.global-chat-message-text img').count(), 0);
        assert.equal(await page.evaluate(() => window.badChat), undefined);

        await page.evaluate(() => {
            app.socket.emit = function (event, ...args) {
                if (event !== 'global_chat_msg') return realEmit.call(this, event, ...args);
                setTimeout(() => args.at(-1)({ ok: false, reason: 'err_chat_save_failed' }), 30);
                return this;
            };
        });
        await page.locator('#global-chat-input').fill('Draft after failed persistence');
        await page.locator('#btn-global-send').click();
        await page.waitForFunction(() => !app.globalChat.mutationPending);
        assert.equal(await page.locator('#global-chat-input').inputValue(), 'Draft after failed persistence');
        assert.equal(await page.locator('#global-chat-status').isVisible(), true);
        assert.equal(await page.locator('#btn-global-send').isEnabled(), true);

        fs.mkdirSync(output, { recursive: true });
        for (const [width, height] of [[320, 568], [360, 780], [768, 1024]]) {
            await page.setViewportSize({ width, height });
            await page.waitForFunction(height =>
                document.documentElement.style.getPropertyValue('--global-chat-height') === height + 'px', height);
            await page.locator('#global-chat-input').fill('x'.repeat(550));
            const geometry = await page.locator('#global-chat-input').evaluate(input => {
                const rect = input.getBoundingClientRect();
                return { x: rect.x, y: rect.y, width: rect.width, height: rect.height,
                    scrollWidth: input.scrollWidth, clientWidth: input.clientWidth, viewport: innerHeight };
            });
            assert(geometry.height > 45, 'Long drafts grow vertically');
            assert(geometry.scrollWidth <= geometry.clientWidth + 1, 'Long unbroken text wraps without horizontal scrolling');
            assert(geometry.x >= 0 && geometry.x + geometry.width <= width + 1);
            assert(geometry.y >= 0 && geometry.y + geometry.height <= height + 1, JSON.stringify(geometry));
            await page.screenshot({ path: path.join(output, `${width}x${height}.png`) });
        }
        await checkKeyboardLayouts(page);
        await page.evaluate(() => {
            app.socket.emit = function (event, ...args) {
                if (event !== 'global_chat_msg') return realEmit.call(this, event, ...args);
                this.disconnect();
                return this;
            };
        });
        await page.locator('#global-chat-input').fill('Draft retained after disconnect');
        await page.locator('#btn-global-send').click();
        await page.waitForFunction(() => !app.globalChat.mutationPending);
        assert.equal(await page.locator('#global-chat-input').inputValue(), 'Draft retained after disconnect');
        assert.equal(await page.locator('#btn-global-send').isEnabled(), true);
        assert.deepEqual(errors, []);
        console.log('Global Chat browser composer: send/ack, double-click protection, literal HTML, draft recovery, wrapping, caret and keyboard layouts at 170/200/550 characters across 10 themes and 3 phone sizes passed.');
    } finally {
        await browser?.close();
        if (server.exitCode === null) {
            const exited = new Promise(resolve => server.once('exit', resolve));
            server.kill();
            await exited;
        }
    }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
