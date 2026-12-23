const names = ['dev','staging','master'];
export function previewMode(env) {
  const name = env.LC_PREVIEW;
  if (!name && !names.some(n => env.PUBLIC_URL === 'https://'+n+'.laundry.center')) return '';
  if (!names.includes(name) || env.PUBLIC_URL !== 'https://'+name+'.laundry.center' ||
      !env.DB_NAME?.endsWith('_lc'+name) || env.DB_NAME !== env.DB_USER || env.LC_AGENT_DATABASE)
    throw new Error('Preview environment mismatch');
  return name;
}

export function previewGuard(name) {
  return (req,res,next) => {
    res.set({'X-Robots-Tag':'noindex, nofollow','Cache-Control':'no-store','X-Laundry-Environment':name});
    if (process.env.LC_BUILD) res.set("X-Laundry-Build",process.env.LC_BUILD);
    if (req.hostname !== name+'.laundry.center') return res.sendStatus(421);
    if (!['GET','HEAD'].includes(req.method)) return res.sendStatus(405);
    if (req.path==='/robots.txt') return res.type('text').send('User-agent: *\nDisallow: /\n');
    if (!/^\/(?:healthz|catalog\/?|equipment\/[a-z0-9-]+\/?|api\/catalog\/[a-z0-9/-]+|plans|terms|privacy|payment-savings|laundry-services|images\/[\w.-]+|[\w.-]+\.(?:css|js|mjs|svg|jpg))?$/.test(req.path))
      return res.status(404).type('text').send(name.toUpperCase()+' preview • Private and transactional features are disabled.');
    delete req.headers.cookie;
    return next();
  };
}
