export const laundryOrigin='https://laundry.center';
export const legacyOrigin='https://laundrocat.4dfw.biz';

export function publicOrigin(configured=process.env.PUBLIC_URL,production=process.env.NODE_ENV==='production') {
  const origin=new URL(configured||(production?laundryOrigin:'http://localhost:3000')).origin;
  return production&&[legacyOrigin,'https://www.laundry.center'].includes(origin)?laundryOrigin:origin;
}

export function canonicalRedirect(host,method,path,origin) {
  if (origin!==laundryOrigin||!['GET','HEAD'].includes(method)||!path?.startsWith('/')) return null;
  const hostname=host?.toLowerCase().replace(/:443$/,'');
  if (hostname==='www.laundry.center') return origin+path;
  if (hostname!=='laundrocat.4dfw.biz') return null;
  const pathname=path.split('?')[0];
  const publicPage=/^\/(?:|catalog\/?|equipment\/[a-z0-9-]+\/?|plans\/?|terms\/?|privacy\/?|payment-savings\/?|laundry-services\/?|sitemap\.xml|robots\.txt)$/.test(pathname);
  return publicPage?origin+path:null;
}
