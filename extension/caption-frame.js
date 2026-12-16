// HoloStreamManager Chat Bridge - 埋め込みプレーヤー内で字幕の文字を読み取り、親ページ（ホロストリーマー）へ渡す
(function () {
    if (window.top === window) return;
    const ALLOWED = [/^https:\/\/hidetatsuishii\.github\.io$/, /^http:\/\/localhost(:\d+)?$/, /^http:\/\/127\.0\.0\.1(:\d+)?$/];
    const anc = location.ancestorOrigins;
    const parentOrigin = anc && anc.length ? anc[0] : '';
    if (!ALLOWED.some(re => re.test(parentOrigin))) return;

    const m = location.pathname.match(/\/embed\/([0-9A-Za-z_-]{11})/);
    const videoId = m ? m[1] : '';
    let enabled = false;
    let last = null;

    const style = document.createElement('style');
    style.textContent = '.ytp-caption-window-container { opacity: 0 !important; }';

    function readCaption() {
        const lines = document.querySelectorAll('.ytp-caption-window-container .caption-visual-line');
        let text;
        if (lines.length) {
            text = Array.from(lines).map(l => l.textContent.trim()).filter(Boolean).join('\n');
        } else {
            text = Array.from(document.querySelectorAll('.ytp-caption-segment')).map(s => s.textContent.trim()).filter(Boolean).join(' ');
        }
        return text;
    }

    let scheduled = false;
    function check() {
        scheduled = false;
        if (!enabled) return;
        const text = readCaption();
        if (text === last) return;
        last = text;
        window.parent.postMessage({ hsm: 'caption', videoId, text }, parentOrigin);
    }

    const observer = new MutationObserver(() => {
        if (!enabled || scheduled) return;
        scheduled = true;
        setTimeout(check, 120);
    });

    window.addEventListener('message', (e) => {
        if (e.origin !== parentOrigin || !e.data || e.data.hsm !== 'caption-control') return;
        enabled = !!e.data.capture;
        if (e.data.hideNative) {
            if (!style.isConnected) (document.head || document.documentElement).appendChild(style);
        } else if (style.isConnected) {
            style.remove();
        }
        if (enabled) {
            observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
            last = null;
            check();
        } else {
            observer.disconnect();
        }
    });
})();
