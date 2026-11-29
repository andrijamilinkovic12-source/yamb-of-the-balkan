const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium } = require(process.env.YAMB_PLAYWRIGHT_PATH || 'playwright');
const { makeHarness } = require('./live-stage-test-harness.cjs');
const base = process.env.GREEN_QA_BASE_URL || 'http://127.0.0.1:3130';
const output = 'tmp/wedding-kolo-preview';
const themes = ['dark', 'light', 'medium', 'winter', 'neon', 'amethyst', 'easter', 'desert', 'moon', 'severna'];

(async () => {
    const horns = new Set();
    for (const theme of themes) {
        const h = makeHarness({ theme }), audio = [];
        h.setSoundManager({ balkanTrumpet: (...args) => audio.push(args), stopBalkanMusic: () => audio.push('stop') });
        const scene = new h.Stage(h.owner, 'balkan'); await scene.start();
        const src = scene.images.trumpet.src; horns.add(src);
        assert(fs.existsSync('www/' + src)); assert(!audio.length);
        h.step(0); h.step(3000); h.step(7900);
        assert.deepEqual(audio, [[60 / 144, 0.045]]);
        assert(scene.weddingPetals.length <= 44 && scene.weddingCloth.width === 640);
        h.setTheme(theme === 'light' ? 'dark' : 'light'); h.step(7970); scene.stop();
        assert.deepEqual(audio, [[60 / 144, 0.045], 'stop']);
        assert.equal(h.frames.size, 0); assert.equal(h.body.children.length, 0);
    }
    assert.equal(horns.size, 10);
    fs.mkdirSync(output, { recursive: true });
    const browser = await chromium.launch({ channel: 'msedge' });
    try {
        for (const [theme, width, height] of [['dark', 390, 844], ['neon', 320, 480], ['light', 1280, 800]]) {
            const page = await browser.newPage({ viewport: { width, height } }), errors = [];
            page.on('pageerror', error => errors.push(error.message));
            await page.addInitScript(() => localStorage.setItem('yamb_sound', 'false'));
            await page.goto(base + '/qa/theme-live-effects-review.html?effect=balkan&sound=1&theme=' + theme);
            await page.waitForFunction(() => window.qaFx?.fx.stageScene?.weddingCloth);
            const sample = await page.evaluate(() => {
                const s = qaFx.fx.stageScene, c = s.ctx;
                cancelAnimationFrame(s.raf); clearTimeout(s.timer);
                const draw = t => {
                    s.startedAt = 0; s.lastFrame = -100; s.frame(t); cancelAnimationFrame(s.raf);
                    const { mid, floor, cast } = s.weddingSet, scale = c.getTransform();
                    return c.getImageData((mid - cast / 2) * scale.a, (floor - cast * 0.52) * scale.d,
                        cast * scale.a, cast * 0.53 * scale.d).data;
                };
                const atBeat = beat => (0.045 + beat * 60 / 144) * 1000;
                const paint = c.drawImage.bind(c), soles = [380,409,379,409,387,409,380,409];
                let feet = [];
                c.drawImage = (image,...args) => {
                    const [,sy,,sh,dx,dy,dw,dh] = args;
                    if (image === s.images.dancers && sy > 330 && sy + sh === 410) {
                        const sole = soles[feet.length];
                        const p = new DOMPoint(dx + dw / 2, dy + (sole-sy)*dh/sh).matrixTransform(c.getTransform());
                        feet.push([p.x,p.y]);
                    }
                    paint(image,...args);
                };
                const pose = beat => { feet=[]; draw(atBeat(beat)); return feet; };
                const steps=[];
                for (let count=0; count<8; count++) {
                    steps.push([pose(8+count),pose(8+count+.5),pose(9+count)]);
                }
                c.drawImage=paint;
                const { mid,floor,cast,hem } = s.weddingSet;
                window.weddingFrameQA = beat => { s.startedAt=0; s.lastFrame=-100; s.frame(atBeat(beat)); cancelAnimationFrame(s.raf); };
                const x=Math.floor(mid-cast*.61), y=Math.floor(floor-cast*.56);
                const clip = {x,y,width:Math.ceil(cast*1.22),height:Math.ceil(floor-y+hem*.35)};
                const a = draw(2090), b = draw(2310); let different = 0, solid = 0;
                for (let i = 0; i < a.length; i += 4) {
                    if (Math.abs(a[i] - b[i]) > 15) different++;
                    if (b[i + 3] > 220) solid++;
                }
                return { different, solid, steps, clip, size: [s.images.dancers.naturalWidth, s.images.dancers.naturalHeight] };
            });
            assert.deepEqual(sample.size, [800, 410]); assert(sample.different > 300 && sample.solid > 1000);
            for (const [count, [start,mid,end]] of sample.steps.entries()) {
                assert(start.length===8 && mid.length===8 && end.length===8);
                for(let i=0;i<8;i++) {
                    const active = (count<4 ? (count+1)%2 : count%2) === i%2;
                    if(active) {
                        assert(mid[i][1] < start[i][1]-2, 'Swing foot must visibly rise');
                        assert((end[i][0]-start[i][0])*(count<4 ? 1 : -1)>2, 'Reverse direction on the second phrase');
                        assert(Math.abs(end[i][1]-start[i][1])<.05, 'Foot must land back on the floor');
                    } else {
                        for(const p of [mid[i],end[i]]) assert(Math.hypot(p[0]-start[i][0],p[1]-start[i][1])<.05, 'Supporting shoe slid');
                    }
                }
            }
            await page.screenshot({ path: output + '/' + theme + '.png' });
            if (theme === 'dark' && process.env.YAMB_SHARP_PATH) {
                const sharp = require(process.env.YAMB_SHARP_PATH), frames = [], clip = sample.clip;
                for (let i=0;i<48;i++) {
                    await page.evaluate(beat=>weddingFrameQA(beat), 8+i/6);
                    const frame = await page.screenshot({clip});
                    frames.push(await sharp(frame).removeAlpha().raw().toBuffer());
                }
                const file = output+'/korak-kola.gif';
                const delays = frames.map((_, i) => 10 * (Math.round((i+1)*100*60/144/6) - Math.round(i*100*60/144/6)));
                await sharp(Buffer.concat(frames), {raw:{width:clip.width,height:clip.height*48,channels:3,pageHeight:clip.height}})
                    .gif({delay:delays,loop:0,effort:3}).toFile(file);
                assert.deepEqual((await sharp(file,{animated:true}).metadata()).delay, delays);
            }
            await page.locator('[data-effect="stop"]').click();
            assert.equal(await page.locator('.live-stage-effect').count(), 0);
            if (theme === 'dark') {
                const result = await page.evaluate(async () => {
                    const sound = app.soundMgr, rate = 24000;
                    const render = async cut => {
                        sound.enabled = true; sound.musicEnabled = true; sound.musicVolume = 0.5;
                        let resumes = 0;
                        sound.bgMusic = { paused: false, pause() { this.paused = true; } };
                        sound.playMusic = () => { resumes++; sound.bgMusic.paused = false; };
                        const ctx = sound.ctx = new OfflineAudioContext(1, rate * 9, rate);
                        sound.balkanTrumpet();
                        if (!sound.bgMusic.paused) throw new Error('Background track still playing');
                        const voices = sound.balkanNodes.length;
                        const task = cut && ctx.suspend(1.4).then(() => { sound.stopBalkanMusic(true); return ctx.resume(); });
                        const data = (await ctx.startRendering()).getChannelData(0);
                        if (task) await task;
                        sound.stopBalkanMusic(true); sound.stopBalkanMusic(true);
                        const peak = (start, end) => data.subarray(start * rate, end * rate).reduce((v, n) => Math.max(v, Math.abs(n)), 0);
                        return { sections: [peak(0.06, 0.5), peak(1.65, 2.5), peak(7.8, 8.3)], silence: peak(8.6, 9),
                            resumes, voices, remaining: sound.balkanNodes.length, timer: sound.balkanStopTimer };
                    };
                    return [await render(false), await render(true)];
                });
                const [full, stopped] = result;
                assert(full.sections.every(n => n > 0.06 && n < 1)); assert.equal(full.silence, 0);
                assert.deepEqual(stopped.sections.slice(1), [0, 0]);
                for (const r of result) {
                    assert(r.voices < 32); assert.equal(r.resumes, 1); assert.equal(r.remaining, 0); assert.equal(r.timer, null);
                }
            }
            assert.deepEqual(errors, []); await page.close();
        }
        const h = makeHarness({ reduced: true });
        h.setSoundManager({ balkanTrumpet() { throw Error('Music in reduced motion'); } });
        const scene = new h.Stage(h.owner, 'balkan'); await scene.start(); h.step(0); h.step(700); h.step(2600);
        assert.equal(h.body.children.length, 0);
        console.log('Wedding: ten themed horns, moving cast on three viewports, offline audio, interruption, background music restoration and quiet reduced motion passed.');
    } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
