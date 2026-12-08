import asyncio, json, math, sys
from playwright.async_api import async_playwright

BASE = 'http://localhost:4173'
OUT = '/home/claude/e2e/out'

async def pen(cdp, typ, x, y, force=0.0, tilt=(0, 0)):
    p = dict(type=typ, x=x, y=y, pointerType='pen', force=force, tiltX=tilt[0], tiltY=tilt[1], button='left' if typ != 'mouseMoved' else 'none',
             buttons=1 if typ != 'mouseReleased' else 0, clickCount=1 if typ != 'mouseMoved' else 0)
    if typ == 'mouseMoved' and force == 0: p['buttons'] = 0
    await cdp.send('Input.dispatchMouseEvent', p)

async def stroke(cdp, pts, delay=0.008):
    x, y, f = pts[0]
    await pen(cdp, 'mousePressed', x, y, f, (25, -10))
    for x, y, f in pts[1:]:
        await pen(cdp, 'mouseMoved', x, y, f, (25, -10)); await asyncio.sleep(delay)
    x, y, f = pts[-1]
    await pen(cdp, 'mouseReleased', x, y, 0)

async def main():
    async with async_playwright() as pw:
        br = await pw.chromium.launch(executable_path='/usr/bin/google-chrome', headless=True, args=['--no-sandbox'])
        ctx = await br.new_context(viewport={'width': 1180, 'height': 820}, device_scale_factor=2, has_touch=False)
        errors = []
        a = await ctx.new_page()
        a.on('pageerror', lambda e: errors.append(('A', str(e))))
        a.on('console', lambda m: errors.append(('A', m.text)) if m.type == 'error' else None)
        await a.goto(BASE + '/login'); await a.wait_for_selector('text=Explore the demo as', timeout=20000)
        await a.locator('button:has-text("Individual"), button:has-text("Sam"), button:has-text("Alex")').first.click()
        await a.wait_for_url('**/app', timeout=15000)

        # snapshot of persisted tables before
        async def idb_dump(page):
            return await page.evaluate('''async () => {
              const dbs = await indexedDB.databases(); const out = {};
              for (const d of dbs) { const db = await new Promise((res, rej) => { const r = indexedDB.open(d.name); r.onsuccess = () => res(r.result); r.onerror = rej; });
                for (const s of db.objectStoreNames) { const tx = db.transaction(s); const all = await new Promise(res => { const r = tx.objectStore(s).getAll(); const k = tx.objectStore(s).getAllKeys(); r.onsuccess = () => { k.onsuccess = () => res([k.result, r.result]); }; });
                  all[0].forEach((key, i) => out[d.name + '/' + s + '/' + key] = JSON.stringify(all[1][i])); } db.close(); }
              return out; }''')
        before = await idb_dump(a)
        ls_before = await a.evaluate('JSON.stringify(Object.assign({}, localStorage))')

        await a.goto(BASE + '/app/live'); await a.wait_for_selector('text=Start live session')
        await a.screenshot(path=f'{OUT}/01_start.png')
        await a.click('text=Start live session')
        await a.wait_for_selector('text=Session code'); 
        code = (await a.locator('p.select-all').inner_text()).replace('-', '').strip()
        print('session code', code)
        await a.keyboard.press('Escape')

        b = await ctx.new_page(); await b.set_viewport_size({'width': 820, 'height': 1100})   # different size / orientation
        b.on('pageerror', lambda e: errors.append(('B', str(e))))
        await b.goto(f'{BASE}/live/{code}')
        await b.wait_for_selector('text=Live', timeout=15000)
        await asyncio.sleep(1.0)

        cdp = await ctx.new_cdp_session(a)
        box = await a.locator('canvas').first.bounding_box()
        print('writer canvas box', box)
        ox, oy = box['x'], box['y']
        # 1. pressure ramp: same horizontal line, light -> heavy -> light
        pts = [(ox + 80 + i * 3, oy + 120 + math.sin(i / 14) * 6, 0.08 + 0.85 * math.sin(i / 100 * math.pi) ** 1) for i in range(0, 101)]
        await stroke(cdp, pts)
        # 2. constant light, constant heavy
        await stroke(cdp, [(ox + 80 + i * 3, oy + 200, 0.12) for i in range(80)])
        await stroke(cdp, [(ox + 80 + i * 3, oy + 260, 0.9) for i in range(80)])
        # 3. circle (slow) and fast loop
        await stroke(cdp, [(ox + 700 + 90 * math.cos(t / 60 * 2 * math.pi), oy + 200 + 90 * math.sin(t / 60 * 2 * math.pi), 0.45) for t in range(61)], delay=0.012)
        await stroke(cdp, [(ox + 500 + 70 * math.cos(t / 14 * 2 * math.pi), oy + 420 + 70 * math.sin(t / 14 * 2 * math.pi), 0.5) for t in range(15)], delay=0.002)
        # 4. handwriting-like: 'e' loops
        await stroke(cdp, [(ox + 120 + t * 2.2 + 14 * math.cos(t / 3), oy + 400 + 16 * math.sin(t / 3), 0.2 + 0.4 * abs(math.sin(t / 9))) for t in range(120)])
        await asyncio.sleep(1.2)
        await a.screenshot(path=f'{OUT}/02_writer.png'); await b.screenshot(path=f'{OUT}/03_viewer.png')

        # viewer canvas stroke thickness vs writer
        async def thickness(page, sel, x0, x1, ycentre_frac=None):
            return None
        vstate = await b.evaluate('''() => { const c = document.querySelector('canvas[role=img]'); const w = c.width, h = c.height; const d = c.getContext('2d').getImageData(0,0,w,h).data; let ink = 0; for (let i = 0; i < d.length; i += 4) if (d[i+3] > 10 && d[i] < 200) ink++; return {w, h, ink}; }''')
        print('viewer canvas', vstate)
        assert vstate['ink'] > 2000, 'viewer shows no ink'

        # compare writer vs viewer render: write the viewer canvas as PNG and sample column thickness along the pressure line
        async def col_thickness(page, selector, region):
            return await page.evaluate('''([sel, r]) => { const c = document.querySelector(sel); const ctx = c.getContext('2d'); 
               const W = c.width, H = c.height; const out = [];
               for (const fx of r.xs) { const x = Math.round(fx * W); const col = ctx.getImageData(x, Math.round(r.y0 * H), 1, Math.round((r.y1 - r.y0) * H)).data; let n = 0; for (let i = 0; i < col.length; i += 4) if (col[i+3] > 20 && col[i] < 200) n++; out.push(n / (W / 1600)); }
               return out; }''', [selector, region])
        # viewer: logical sheet is 1600x1200 across the canvas; the pressure line is near y=120/scale; find via writer zoom
        zoom_scale = box['width'] / 1600
        yfrac = (120 / zoom_scale) / 1200
        xs = [(80 + k * 30) / zoom_scale / 1600 for k in (1, 3, 5, 7, 9, 11, 13, 15)]
        # measure on the viewer around the line; widen vertical region to capture the wave amplitude then take thickness as the min run
        th = await b.evaluate('''([zs]) => { const c = document.querySelector('canvas[role=img]'); const ctx = c.getContext('2d'); const W = c.width, H = c.height; const k = W / 1600;
            const out = []; for (let i = 5; i <= 95; i += 10) { const lx = (80 + i * 3) / zs; const x = Math.round(lx * k);
              const y0 = Math.round(((120 - 40) / zs) * k), y1 = Math.round(((120 + 40) / zs) * k); const col = ctx.getImageData(x, y0, 1, y1 - y0).data;
              let best = 0, run = 0; for (let j = 0; j < col.length; j += 4) { if (col[j+3] > 128 && col[j] < 160) { run++; best = Math.max(best, run); } else run = 0; }
              out.push(+(best / k).toFixed(2)); } return out; }''', [zoom_scale])
        print('viewer thickness along light->heavy->light line (logical px):', th)
        assert max(th) > 2.2 * min(th), 'pressure range not visible on viewer'
        assert th[4] >= th[0] and th[4] >= th[-1], 'peak pressure should be thickest'
        const_light = await b.evaluate('''([zs]) => { const c = document.querySelector('canvas[role=img]'); const ctx = c.getContext('2d'); const W = c.width; const k = W/1600;
            const m = (ly) => { const x = Math.round(((80 + 40*3)/zs)*k); const y0 = Math.round(((ly-30)/zs)*k), y1 = Math.round(((ly+30)/zs)*k); const col = ctx.getImageData(x, y0, 1, y1-y0).data; let n=0; for (let j=0;j<col.length;j+=4) if (col[j+3]>128 && col[j]<160) n++; return +(n/k).toFixed(2); };
            return [m(200), m(260)]; }''', [zoom_scale])
        print('constant light / heavy thickness:', const_light)
        assert const_light[1] > 2.5 * const_light[0], 'heavy should be much thicker than light'

        # no persistence: tables and local storage unchanged by ink
        after = await idb_dump(a)
        changed = {k for k in set(before) | set(after) if before.get(k) != after.get(k)}
        stroke_in_idb = [k for k, v in after.items() if '"type":"stroke"' in v and k not in before]
        print('IndexedDB entries changed during live writing:', sorted(changed)[:6], '| new entries containing strokes:', stroke_in_idb)
        ls_after = await a.evaluate('JSON.stringify(Object.assign({}, localStorage))')
        assert 'stroke' not in ls_after.replace('straightenHighlight', ''), 'ink leaked into localStorage'
        assert not stroke_in_idb, 'ink leaked into IndexedDB'

        # undo / clear propagate
        n0 = await b.evaluate("document.querySelector('canvas[role=img]').getContext('2d').getImageData(0,0,1,1).data[3]")
        await a.click('button[aria-label="Undo"]'); await asyncio.sleep(0.6)
        await a.screenshot(path=f'{OUT}/04_after_undo.png'); await b.screenshot(path=f'{OUT}/05_viewer_after_undo.png')
        await a.click('button[aria-label^="Clear the sheet"]'); await asyncio.sleep(0.8)
        ink_after_clear = await b.evaluate('''() => { const c = document.querySelector('canvas[role=img]'); const d = c.getContext('2d').getImageData(0,0,c.width,c.height).data; let ink = 0; for (let i = 0; i < d.length; i += 4) if (d[i+3] > 10 && d[i] < 200) ink++; return ink; }''')
        print('viewer ink pixels after clear:', ink_after_clear)
        assert ink_after_clear == 0
        await a.click('button[aria-label="Undo"]'); await asyncio.sleep(0.8)      # undo the clear: strokes return on both
        back = await b.evaluate('''() => { const c = document.querySelector('canvas[role=img]'); const d = c.getContext('2d').getImageData(0,0,c.width,c.height).data; let ink = 0; for (let i = 0; i < d.length; i += 4) if (d[i+3] > 10 && d[i] < 200) ink++; return ink; }''')
        print('viewer ink after undoing the clear:', back); assert back > 2000

        # late joiner
        c = await ctx.new_page(); await c.set_viewport_size({'width': 1024, 'height': 768}); await c.goto(f'{BASE}/live/{code}'); await asyncio.sleep(2.5)
        late = await c.evaluate('''() => { const k = document.querySelector('canvas[role=img]'); const d = k.getContext('2d').getImageData(0,0,k.width,k.height).data; let ink = 0; for (let i = 0; i < d.length; i += 4) if (d[i+3] > 10 && d[i] < 200) ink++; return ink; }''')
        print('late joiner ink pixels:', late); assert late > 1000
        await c.screenshot(path=f'{OUT}/06_latejoiner.png')

        # rotate the writer's iPad: viewport swap, sheet must refit and keep drawing accurately
        await a.set_viewport_size({'width': 820, 'height': 1180}); await asyncio.sleep(0.6)
        await a.screenshot(path=f'{OUT}/07_writer_rotated.png')

        # end session
        await a.click('button:has-text("End")'); await a.click('button:has-text("End session"):not([aria-label])') if await a.locator('button:has-text("End session")').count() > 1 else None
        await asyncio.sleep(1.0)
        txt = await b.inner_text('body'); print('viewer after end ->', 'ended' in txt.lower())
        print('page errors:', [e for e in errors if 'Failed to load resource' not in e[1]][:5])
        await br.close()

asyncio.run(main())
