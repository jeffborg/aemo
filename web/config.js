// nemweb-proxy deployment. Override for local work with ?proxy=http://localhost:8787
export const PROXY =
  new URLSearchParams(globalThis.location?.search).get('proxy') || 'https://nemweb.borgs.net';
