'use strict';
const fs=require('node:fs'),path=require('node:path');
const helper="export async function waitForFreshTotp(\n    wait: (ms: number) => Promise<unknown>,\n    now: () => number = Date.now\n): Promise<void> {\n    const remaining = 30000 - (now() % 30000)\n    if (remaining < 5000) {\n        await wait(remaining + 100)\n        if (30000 - (now() % 30000) < 5000) {\n            throw new Error('TOTP freshness window unavailable')\n        }\n    }\n}\n";

// Diagnostic labels only. Never expose page text, exception messages or credentials.
function diagnose(source) {
 if(!source.includes('private async confirmAdvance(') || source.includes('TOTP_WAIT_TIMEOUT')) return source;
 const replaceOnce=(before,after)=>{
   if(source.split(before).length!==2) throw new Error('Unsupported TOTP diagnostic source');
   source=source.replace(before,()=>after);
 };
 for(const [original,timeout] of [
   ['Unable to submit TOTP code','TOTP_SUBMIT_TIMEOUT'],
   ['TOTP challenge did not advance after submitting the code','TOTP_WAIT_TIMEOUT']
 ]) {
   const before="} catch {\n            throw new Error('"+original+"')";
   replaceOnce(before,` } catch (error) {
            const name = error instanceof Error ? error.name : ''
            const message = error instanceof Error ? error.message : ''
            const label = name === 'TimeoutError' ? '${timeout}'
                : /TargetClosedError|ProtocolError|browser.*(?:closed|disconnected)|page.*closed|execution context was destroyed|target crashed|frame was detached|protocol error/i.test(name + ' ' + message)
                    ? 'TOTP_BROWSER_ERROR' : 'TOTP_UNKNOWN_ERROR'
            throw new Error(label + ': ${original}')`.trimStart());
 }
 replaceOnce("                    if (Array.from(errors).some(element => visible(element) && element.textContent?.trim()))\n                        return 'rejected'",
 `                    const alerts = Array.from(errors).filter(element => visible(element) && element.textContent?.trim())
                    if (alerts.some(element => element.matches('#idDiv_SAOTCC_Error, #idDiv_SAOTCC_ErrorMsg')))
                        return 'rejected'
                    if (alerts.length) return 'alert'`);
 replaceOnce("                advanced = (await outcome.jsonValue()) === 'advanced'",
 `                const result = await outcome.jsonValue()
                advanced = result === 'advanced'
                if (!advanced) {
                    this.bot.logger.warn(this.bot.isMobile, 'LOGIN-TOTP',
                        result === 'rejected' ? 'TOTP_PROVIDER_REJECTED' : 'TOTP_UNCONFIRMED_ALERT')
                }`);
 replaceOnce("throw new Error('TOTP verification was rejected')","throw new Error('TOTP verification did not advance; see private diagnostic')");
 return source;
}

// Instrument only the pinned, temporary build. No DOM contents, URL or network payloads.
function traceVerification(source) {
 if(!source.includes('private async confirmAdvance(') || source.includes('private async observeVerification(')) return source;
 function edit(before,after,count=1){
   if(source.split(before).length!==count+1) throw new Error('Unsupported verification trace source');
   source=source.split(before).join(after);
 }
 edit('private async submitCode(page: Page)',`private async observeVerification(page: Page): Promise<boolean> {
        const started = Date.now()
        const enabled = process.env.REWARDS_CONTROL_EVENTS === '1' && !!process.env.REWARDS_REPORT_DIR
        let field = 'unknown'
        let sampled = 0
        let active = enabled
        let busy = false
        const mark = (event: string) => {
            if (!active) return
            try {
                const at = Date.now()
                process.stdout.write('VERIFY_TIMELINE ' + JSON.stringify({
                    event, at, elapsedMs: at - started, field, sampleAgeMs: sampled ? at - sampled : null
                }) + '\\n')
            } catch { /* telemetry never determines login outcome */ }
        }
        const sample = async () => {
            if (!active || busy) return
            busy = true
            let next = 'unknown'
            try {
                next = await page.evaluate(selector => {
                    const fields = Array.from(document.querySelectorAll(selector))
                    if (!fields.length) return 'absent'
                    return fields.some(el => el.getClientRects().length > 0 &&
                        getComputedStyle(el).visibility !== 'hidden') ? 'visible' : 'hidden'
                }, TOTP_INPUT_SELECTOR)
            } catch { /* navigation can destroy the context */ }
            busy = false
            if (!active) return
            sampled = Date.now()
            if (next !== field) {
                field = next
                mark('field_change')
            }
        }
        const onNav = (frame: ReturnType<Page['mainFrame']>) => {
            if (frame !== page.mainFrame()) return
            field = 'unknown'
            sampled = 0
            mark('main_navigation')
        }
        let timer: ReturnType<typeof setInterval> | undefined
        try {
            if (enabled) {
                try {
                    page.on('framenavigated', onNav)
                    timer = setInterval(() => { void sample() }, 500)
                    void sample()
                } catch { /* optional observation */ }
            }
            await this.submitCode(page, mark)
            mark('wait_start')
            return await this.confirmAdvance(page, mark)
        } catch (error) {
            const tag = error instanceof Error ? error.message.split(':')[0] : ''
            switch (tag) {
                case 'TOTP_SUBMIT_TIMEOUT': mark('submit_timeout'); break
                case 'TOTP_WAIT_TIMEOUT': mark('wait_timeout'); break
                case 'TOTP_BROWSER_ERROR': mark('browser_error'); break
                default: mark('unknown_error')
            }
            throw error
        } finally {
            active = false
            if (timer) clearInterval(timer)
            if (enabled) {
                try { page.off('framenavigated', onNav) } catch { /* page closed */ }
            }
        }
    }

    private async submitCode(page: Page, mark: (event: string) => void)`);
 edit('await button.click({ timeout: 5000 })',`mark('click_start')
            await button.click({ timeout: 5000 })
            mark('click_done')`);
 edit('private async confirmAdvance(page: Page)', 'private async confirmAdvance(page: Page, mark: (event: string) => void)');
 edit("advanced = result === 'advanced'",`advanced = result === 'advanced'
                mark(advanced ? 'next_step' : result === 'rejected' ? 'provider_error' : 'unconfirmed_alert')`);
 edit('await this.submitCode(page)', 'const advanced = await this.observeVerification(page)',2);
 edit('if (!(await this.confirmAdvance(page)))', 'if (!advanced)',2);
 return source;
}
function patch(root){
 const file=path.join(root,'src/browser/auth/methods/Totp2FALogin.ts');
 const target="                const code = this.generateTotpCode(totpSecret)";
 const legacy="                await waitForFreshTotp(ms => this.bot.utils.wait(ms))\n"+target;
 const injected="                const normalizedTotpSecret = totpSecret.replace(/\\s+/g, '').toUpperCase()\n"+
 "                if (!/^[A-Z2-7]+=*$/.test(normalizedTotpSecret) || /^\\d{6}$/.test(normalizedTotpSecret)) {\n"+
 "                    throw new Error('TOTP secret must be a Base32 setup key, not a six-digit code')\n"+
 "                }\n"+
 "                await waitForFreshTotp(ms => this.bot.utils.wait(ms))\n"+target;
 let source=fs.readFileSync(file,'utf8');
 if(source.includes(legacy) && !source.includes(injected)) source=source.replace(legacy,injected);
 if(source.includes(injected)){
   if(!source.includes("import { waitForFreshTotp } from './TotpFreshness'"))throw new Error('Incomplete TOTP freshness patch');
 }else{
   if(source.split(target).length!==2)throw new Error('Unsupported TOTP source; refusing broad replacement');
   source="import { waitForFreshTotp } from './TotpFreshness'\n"+source.replace(target,injected);
 }
 fs.writeFileSync(path.join(root,'src/browser/auth/methods/TotpFreshness.ts'),helper);
 fs.writeFileSync(file,traceVerification(diagnose(source)));
}
module.exports={patch,helper};

