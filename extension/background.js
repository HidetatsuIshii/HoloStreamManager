// HoloStreamManager Chat Bridge - Service Worker
// 状態は持たず、ページからの依頼ごとに YouTube へ取りに行って結果を返すだけ。
importScripts('yt-chat.js');

const VERSION = chrome.runtime.getManifest().version;

// 拡張機能から送るリクエストは Origin が chrome-extension:// になり、YouTube API に 403 で拒否される。
// この Service Worker が送るリクエスト（タブに属さないもの）に限り、Origin を YouTube に書き換える。
const ORIGIN_RULE_ID = 1;
const rulesReady = chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [ORIGIN_RULE_ID],
    addRules: [{
        id: ORIGIN_RULE_ID,
        priority: 1,
        action: {
            type: 'modifyHeaders',
            requestHeaders: [
                { header: 'origin', operation: 'set', value: 'https://www.youtube.com' },
                { header: 'referer', operation: 'set', value: 'https://www.youtube.com/' }
            ]
        },
        condition: {
            urlFilter: '||www.youtube.com/youtubei/',
            tabIds: [chrome.tabs.TAB_ID_NONE],
            resourceTypes: ['xmlhttprequest', 'other']
        }
    }]
}).catch(err => console.error('[HSM] ルール登録に失敗', err));

// 字幕の翻訳（ブラウザ内蔵の翻訳が使えないときの予備）
async function translate(text, sl, tl) {
    const url = 'https://translate.googleapis.com/translate_a/single?client=gtx&dt=t' +
        `&sl=${encodeURIComponent(sl || 'auto')}&tl=${encodeURIComponent(tl)}&q=${encodeURIComponent(text)}`;
    const res = await fetch(url, { credentials: 'omit' });
    if (!res.ok) throw new Error(`翻訳エラー (HTTP ${res.status})`);
    const json = await res.json();
    const out = (json && json[0] || []).map(seg => seg && seg[0] || '').join('');
    return { text: out };
}

async function handle(msg) {
    await rulesReady;
    switch (msg && msg.op) {
        case 'hello':
            return { version: VERSION, features: ['chat', 'captions', 'translate', 'asr', 'quality', 'snapshot'] };
        case 'translate':
            return await translate(msg.text, msg.sl, msg.tl);
        case 'init':
            return await YTChat.init(msg.videoId);
        case 'live':
            return await YTChat.fetchLive(msg.client, msg.continuation);
        case 'replay':
            return await YTChat.fetchReplay(msg.client, msg.continuation, msg.offsetMs);
        default:
            return { error: `unknown op: ${msg && msg.op}` };
    }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    handle(msg)
        .then(res => sendResponse(res))
        .catch(err => sendResponse({ error: String((err && err.message) || err) }));
    return true; // 非同期で返す
});
