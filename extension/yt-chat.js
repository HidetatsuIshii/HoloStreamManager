// YouTube チャット取得ライブラリ（ライブ・アーカイブ共通）
// 拡張機能の Service Worker から importScripts で読み込む。Node でのテストでも使えるよう globalThis に公開する。
(function (root) {
    'use strict';

    const FALLBACK_CLIENT_VERSION = '2.20261214.00.00';
    const INNERTUBE = 'https://www.youtube.com/youtubei/v1/live_chat/';

    // ---- 文字列から JSON オブジェクトを1つ切り出す（波括弧の対応を数える） ----
    function extractJsonAfter(html, marker) {
        const at = html.indexOf(marker);
        if (at < 0) return null;
        const start = html.indexOf('{', at + marker.length);
        if (start < 0) return null;
        let depth = 0, inStr = false, esc = false;
        for (let i = start; i < html.length; i++) {
            const c = html[i];
            if (inStr) {
                if (esc) esc = false;
                else if (c === '\\') esc = true;
                else if (c === '"') inStr = false;
                continue;
            }
            if (c === '"') inStr = true;
            else if (c === '{') depth++;
            else if (c === '}') {
                depth--;
                if (depth === 0) {
                    try { return JSON.parse(html.slice(start, i + 1)); } catch (e) { return null; }
                }
            }
        }
        return null;
    }

    function pick(html, re) {
        const m = html.match(re);
        return m ? m[1] : null;
    }

    // ---- 視聴ページを読み、チャットの種類と最初の continuation を返す ----
    async function init(videoId, fetchImpl) {
        const f = fetchImpl || fetch;
        const res = await f(`https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}&hl=ja&gl=JP`, {
            credentials: 'omit',
            headers: { 'Accept-Language': 'ja,en;q=0.8' }
        });
        if (!res.ok) return { mode: 'none', reason: `視聴ページの取得に失敗 (HTTP ${res.status})` };
        const html = await res.text();

        const client = {
            clientName: 'WEB',
            clientVersion: pick(html, /"INNERTUBE_CLIENT_VERSION":"([^"]+)"/) || FALLBACK_CLIENT_VERSION,
            visitorData: pick(html, /"visitorData":"([^"]+)"/) || undefined,
            hl: 'ja',
            gl: 'JP'
        };

        const player = extractJsonAfter(html, 'ytInitialPlayerResponse =');
        const details = (player && player.videoDetails) || {};
        const meta = {
            title: details.title || '',
            author: details.author || '',
            channelId: details.channelId || '',
            isLiveContent: !!details.isLiveContent,
            isLive: !!details.isLive,
            isUpcoming: !!details.isUpcoming,
            lengthSec: Number(details.lengthSeconds) || 0,
            // 自動生成字幕（＝話している言語）の一覧。吹き替え音声がある動画では複数になる
            asrLangs: (((player && player.captions && player.captions.playerCaptionsTracklistRenderer) || {}).captionTracks || [])
                .filter(t => t.kind === 'asr').map(t => t.languageCode)
        };

        const data = extractJsonAfter(html, 'ytInitialData =');
        const lc = data && data.contents && data.contents.twoColumnWatchNextResults &&
            data.contents.twoColumnWatchNextResults.conversationBar &&
            data.contents.twoColumnWatchNextResults.conversationBar.liveChatRenderer;

        if (!lc) {
            const playable = player && player.playabilityStatus && player.playabilityStatus.status;
            let reason = 'この動画にはチャット（リプレイ）がありません';
            if (playable && playable !== 'OK' && playable !== 'LIVE_STREAM_OFFLINE') {
                reason = `再生できない動画です (${playable})`;
            }
            return { mode: 'none', reason, client, meta };
        }

        const cont = lc.continuations && lc.continuations[0] &&
            ((lc.continuations[0].reloadContinuationData || {}).continuation ||
             (lc.continuations[0].timedContinuationData || {}).continuation ||
             (lc.continuations[0].invalidationContinuationData || {}).continuation);
        if (!cont) return { mode: 'none', reason: 'チャットの開始位置を取得できませんでした', client, meta };

        return { mode: lc.isReplay ? 'replay' : 'live', continuation: cont, client, meta };
    }

    async function post(endpoint, body, fetchImpl) {
        const f = fetchImpl || fetch;
        const res = await f(`${INNERTUBE}${endpoint}?prettyPrint=false`, {
            method: 'POST',
            credentials: 'omit',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
        });
        if (!res.ok) throw new Error(`YouTube API エラー (HTTP ${res.status})`);
        return res.json();
    }

    function nextContinuation(lcc) {
        const list = (lcc && lcc.continuations) || [];
        for (const c of list) {
            const d = c.liveChatReplayContinuationData || c.timedContinuationData ||
                c.invalidationContinuationData || c.reloadContinuationData;
            if (d && d.continuation) return { continuation: d.continuation, timeoutMs: d.timeoutMs };
        }
        return null;
    }

    // ---- ライブ: 新着チャットを取得 ----
    async function fetchLive(client, continuation, fetchImpl) {
        const json = await post('get_live_chat', { context: { client }, continuation }, fetchImpl);
        const lcc = json && json.continuationContents && json.continuationContents.liveChatContinuation;
        if (!lcc) return { items: [], continuation: null, ended: true };
        const items = [];
        for (const a of lcc.actions || []) {
            const it = parseAction(a);
            if (it) items.push(it);
        }
        const next = nextContinuation(lcc);
        return {
            items,
            continuation: next ? next.continuation : null,
            timeoutMs: next && next.timeoutMs ? Number(next.timeoutMs) : 5000,
            ended: !next
        };
    }

    // ---- アーカイブ: 指定位置以降のチャットを取得 ----
    async function fetchReplay(client, continuation, offsetMs, fetchImpl) {
        const json = await post('get_live_chat_replay', {
            context: { client },
            continuation,
            currentPlayerState: { playerOffsetMs: String(Math.max(0, Math.floor(offsetMs || 0))) }
        }, fetchImpl);
        const lcc = json && json.continuationContents && json.continuationContents.liveChatContinuation;
        if (!lcc) return { items: [], continuation: null, ended: true };
        const items = [];
        for (const a of lcc.actions || []) {
            const r = a.replayChatItemAction;
            if (!r) continue;
            const off = Number(r.videoOffsetTimeMsec);
            for (const inner of r.actions || []) {
                const it = parseAction(inner);
                if (it) { it.offsetMs = off; items.push(it); }
            }
        }
        const next = nextContinuation(lcc);
        return { items, continuation: next ? next.continuation : null, ended: !next };
    }

    // ---- 表示用に正規化 ----
    function runsOf(msg) {
        const out = [];
        if (!msg) return out;
        if (msg.simpleText) { out.push({ t: 'text', text: msg.simpleText }); return out; }
        for (const r of msg.runs || []) {
            if (r.emoji) {
                const e = r.emoji;
                const thumbs = (e.image && e.image.thumbnails) || [];
                const alt = (e.shortcuts && e.shortcuts[0]) || e.emojiId || '';
                if (e.isCustomEmoji && thumbs.length) {
                    out.push({ t: 'emoji', url: thumbs[thumbs.length - 1].url, alt });
                } else if (e.emojiId && !/^UC/.test(e.emojiId) && e.emojiId.length <= 16) {
                    out.push({ t: 'text', text: e.emojiId }); // 通常の絵文字はそのまま文字で
                } else if (thumbs.length) {
                    out.push({ t: 'emoji', url: thumbs[thumbs.length - 1].url, alt });
                }
            } else if (typeof r.text === 'string') {
                out.push({ t: 'text', text: r.text });
            }
        }
        return out;
    }

    function textOf(t) {
        if (!t) return '';
        if (t.simpleText) return t.simpleText;
        return (t.runs || []).map(r => r.text || '').join('');
    }

    function argbToCss(n) {
        if (typeof n !== 'number') return null;
        const a = ((n >>> 24) & 255) / 255, r = (n >>> 16) & 255, g = (n >>> 8) & 255, b = n & 255;
        return `rgba(${r},${g},${b},${a.toFixed(2)})`;
    }

    function badgesOf(r) {
        const b = { isMember: false, isOwner: false, isModerator: false, isVerified: false };
        for (const x of r.authorBadges || []) {
            const br = x.liveChatAuthorBadgeRenderer;
            if (!br) continue;
            if (br.customThumbnail) b.isMember = true;
            const icon = br.icon && br.icon.iconType;
            if (icon === 'OWNER') b.isOwner = true;
            if (icon === 'MODERATOR') b.isModerator = true;
            if (icon === 'VERIFIED') b.isVerified = true;
        }
        return b;
    }

    function parseAction(a) {
        const add = a.addChatItemAction;
        if (!add || !add.item) return null;
        const item = add.item;
        const key = Object.keys(item)[0];
        const r = item[key];
        if (!r) return null;
        const base = Object.assign({
            id: r.id || '',
            author: textOf(r.authorName),
            authorId: r.authorExternalChannelId || '',
            tsUsec: Number(r.timestampUsec) || 0
        }, badgesOf(r));

        switch (key) {
            case 'liveChatTextMessageRenderer':
                return Object.assign(base, { type: 'text', runs: runsOf(r.message) });
            case 'liveChatPaidMessageRenderer':
                return Object.assign(base, {
                    type: 'paid',
                    amount: textOf(r.purchaseAmountText),
                    color: argbToCss(r.bodyBackgroundColor),
                    runs: runsOf(r.message)
                });
            case 'liveChatPaidStickerRenderer': {
                const thumbs = (r.sticker && r.sticker.thumbnails) || [];
                return Object.assign(base, {
                    type: 'sticker',
                    amount: textOf(r.purchaseAmountText),
                    color: argbToCss(r.backgroundColor || r.moneyChipBackgroundColor),
                    runs: thumbs.length ? [{ t: 'emoji', url: thumbs[thumbs.length - 1].url, alt: 'sticker' }] : []
                });
            }
            case 'liveChatMembershipItemRenderer':
                return Object.assign(base, {
                    type: 'member',
                    isMember: true,
                    header: textOf(r.headerPrimaryText) || textOf(r.headerSubtext),
                    runs: runsOf(r.message).length ? runsOf(r.message) : [{ t: 'text', text: textOf(r.headerSubtext) || 'メンバー加入' }]
                });
            case 'liveChatSponsorshipsGiftPurchaseAnnouncementRenderer': {
                const h = r.header && r.header.liveChatSponsorshipsHeaderRenderer;
                return Object.assign(base, {
                    type: 'gift',
                    isMember: true,
                    author: base.author || textOf(h && h.authorName),
                    runs: [{ t: 'text', text: textOf(h && h.primaryText) || 'メンバーシップギフト' }]
                });
            }
            default:
                return null; // システムメッセージ等は流さない
        }
    }

    root.YTChat = { init, fetchLive, fetchReplay, parseAction, extractJsonAfter };
})(typeof globalThis !== 'undefined' ? globalThis : self);
