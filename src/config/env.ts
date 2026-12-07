import dotenv from 'dotenv';

dotenv.config();

export const env = {
  port: Number(process.env.PORT || 5000),
  nodeEnv: process.env.NODE_ENV || 'development',
  corsOrigin: process.env.CORS_ORIGIN || '*',
  redisUrl: process.env.REDIS_URL || '',
  adminToken: process.env.ADMIN_TOKEN || 'change-me-admin-token',
  // Comma-separated IPs that must never be reported or banned (owner device).
  ownerIps: process.env.OWNER_IPS || '',
};
