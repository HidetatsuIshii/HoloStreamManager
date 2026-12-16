// HoloStreamManager Chat Bridge - ページと拡張機能の橋渡し
(function () {
    const VERSION = chrome.runtime.getManifest().version;
    document.documentElement.dataset.hsmBridge = VERSION;

    window.addEventListener('message', (event) => {
        if (event.source !== window) return;
        const d = event.data;
        if (!d || d.hsm !== 'req') return;

        const reply = (res) => window.postMessage({ hsm: 'res', id: d.id, res }, '*');
        try {
            chrome.runtime.sendMessage(d.msg, (res) => {
                if (chrome.runtime.lastError) {
                    reply({ error: chrome.runtime.lastError.message });
                } else {
                    reply(res);
                }
            });
        } catch (e) {
            // 拡張機能を更新・再読込した直後など
            reply({ error: '拡張機能との接続が切れました。ページを再読み込みしてください。' });
        }
    });

    window.postMessage({ hsm: 'ready', version: VERSION }, '*');
})();
