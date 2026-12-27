(()=>{
  // Shared by the feed cache and the renderer. Links only open on a user click.
  const publishers = new Set([
    "36kr.com", "arxiv.org", "github.com", "huggingface.co", "techcrunch.com", "the-decoder.com",
    "ithome.com", "qbitai.com", "theverge.com", "tmtpost.com", "zhidx.com", "solidot.org",
    "oschina.net", "arstechnica.com", "openai.com", "anthropic.com", "blog.google", "deepmind.google",
    "microsoft.com", "research.google", "ai.meta.com", "venturebeat.com", "wired.com", "jiqizhixin.com",
    "infoq.cn", "epoch.ai", "lesswrong.com",
  ]);
  function newsLink(value) {
    if (typeof value !== "string" || value.length > 2048 || !/^https:\/\/[\w.-]+\//.test(value) || /[\s\\]/.test(value)) return null;
    if (/^https:\/\/(?:mp\.weixin\.qq\.com\/s\/[\w-]{6,128}|ai-bot\.cn\/[\w-]+\/?)$/.test(value)) return value;
    if (/^https:\/\/(?:aihot\.news\/items\/[\w-]{6,96}|x\.com\/\w{1,15}\/status\/\d{6,24}|developer\.ant-ling\.com\/[\w-]+\/blogs\/[\w-]+(?:\.[\w-]+)*)$/.test(value)) return value;
    try {
      const url = new URL(value);
      if (url.pathname === "/" || !publishers.has(url.hostname.replace(/^www\./, ""))) return null;
      return url.href;
    } catch { return null; }
  }
  if (typeof window === "undefined") module.exports = newsLink;
  else (window.__CODEX_USAGE_MONITOR_MODULES__ ||= {}).newsLink = newsLink;
})();
