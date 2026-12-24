import { getStore } from '@netlify/blobs';
import { createShop } from '../lib/core.mjs';
import { handle } from '../lib/http.mjs';

export default async (req, context) => {
  const shop = createShop(getStore({ name: 'shop', consistency: 'strong' }), (k) => Netlify.env.get(k));
  return handle(req, shop, (context.site.url || new URL(req.url).origin).replace(/^http:/, 'https:'));
};
export const config = { path: ['/api', '/api/*'], rateLimit: { windowLimit: 120, windowSize: 60, aggregateBy: ['ip', 'domain'] } };
