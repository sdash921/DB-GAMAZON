const memory = new Map();
let redisClient = null;
async function initCache() {
  if (!process.env.REDIS_URL) return;
  try {
    const { createClient } = require('redis');
    redisClient = createClient({ url: process.env.REDIS_URL });
    redisClient.on('error', err => console.error('Redis connection error:', err.message));
    await redisClient.connect();
    console.log('Redis cache connected');
  } catch (err) {
    redisClient = null;
    console.warn('Redis unavailable; using in-memory cache:', err.message);
  }
}
async function get(key) {
  if (redisClient?.isReady) { const v = await redisClient.get(key); return v ? JSON.parse(v) : null; }
  const item = memory.get(key);
  if (!item || item.expires < Date.now()) { memory.delete(key); return null; }
  return item.value;
}
async function set(key, value, ttl = 30) {
  if (redisClient?.isReady) return redisClient.set(key, JSON.stringify(value), { EX: ttl });
  memory.set(key, { value, expires: Date.now() + ttl * 1000 });
}
async function delPattern(prefix) {
  if (redisClient?.isReady) {
    for await (const key of redisClient.scanIterator({ MATCH: `${prefix}*`, COUNT: 100 })) await redisClient.del(key);
  } else for (const key of memory.keys()) if (key.startsWith(prefix)) memory.delete(key);
}
module.exports = { initCache, get, set, delPattern };
