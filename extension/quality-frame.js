// HoloStreamManager Chat Bridge - 埋め込みプレーヤーを常に最高画質にする
// ページ側の YouTube IFrame API（setPlaybackQuality）は現在は無効なので、
// プレーヤー本体（#movie_player）に直接「最高画質」を指定する。MAIN world で動く。
(function () {
    if (window.top === window) return;
    const ALLOWED = [/^https:\/\/hidetatsuishii\.github\.io$/, /^http:\/\/localhost(:\d+)?$/, /^http:\/\/127\.0\.0\.1(:\d+)?$/];
    const anc = location.ancestorOrigins;
    const parentOrigin = anc && anc.length ? anc[0] : '';
    if (!ALLOWED.some(re => re.test(parentOrigin))) return;

    function apply() {
        const p = document.getElementById('movie_player');
        if (!p || typeof p.getAvailableQualityLevels !== 'function') return;
        let levels = [];
        try { levels = (p.getAvailableQualityLevels() || []).filter(q => q && q !== 'auto'); } catch (e) { return; }
        if (!levels.length) return;
        const best = levels[0];   // 高い順に並んでいる
        try {
            if (p.getPlaybackQuality() === best) return;
            if (typeof p.setPlaybackQualityRange === 'function') p.setPlaybackQualityRange(best, best);
            if (typeof p.setPlaybackQuality === 'function') p.setPlaybackQuality(best);
        } catch (e) { /* 無視 */ }
    }

    // 再生開始・広告明け・ライブの画質追加などに追従するため、定期的に確認する
    setInterval(apply, 3000);
    document.addEventListener('playing', apply, true);
    apply();
})();
