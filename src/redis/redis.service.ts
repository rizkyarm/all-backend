import {
  Injectable,
  OnModuleInit,
  OnModuleDestroy,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';

/**
 * Parse a redis:// or rediss:// URL into ioredis-compatible options.
 * Upstash gives you a single URL like: rediss://default:password@host:6379
 */
function parseRedisUrl(url: string): {
  host: string;
  port: number;
  password?: string;
  tls: boolean;
} {
  try {
    const parsed = new URL(url);
    return {
      host: parsed.hostname,
      port: parseInt(parsed.port || '6379', 10),
      password: decodeURIComponent(parsed.password || '') || undefined,
      tls: parsed.protocol === 'rediss:' || parsed.protocol === 'redis+tls:',
    };
  } catch {
    throw new Error(
      `Invalid REDIS_URL: "${url}". Must be like rediss://default:password@host:6379`,
    );
  }
}

@Injectable()
export class RedisService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RedisService.name);
  private client: Redis;

  constructor(private readonly configService: ConfigService) {
    const redisUrl = this.configService.get<string>('REDIS_URL');
    // REDIS_PASSWORD from env overrides password from URL
    const envPassword =
      this.configService.get<string>('REDIS_PASSWORD') || undefined;

    let host: string;
    let port: number;
    let password: string | undefined;
    let tls = false;

    if (redisUrl) {
      try {
        // Parse URL for host/port/password/TLS
        const opts = parseRedisUrl(redisUrl);
        host = opts.host;
        port = opts.port;
        password = envPassword || opts.password;
        tls = opts.tls;
        this.logger.log(`Redis: URL parsed → ${host}:${port} (TLS: ${tls})`);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.logger.warn(message);
        host = this.configService.get<string>('REDIS_HOST')!;
        port = this.configService.get<number>('REDIS_PORT')!;
        password = envPassword;
        tls = this.configService.get<string>('REDIS_TLS') === 'true';
      }
    } else {
      // Local / Docker Redis
      host = this.configService.get<string>('REDIS_HOST')!;
      port = this.configService.get<number>('REDIS_PORT')!;
      password = envPassword;
      tls = this.configService.get<string>('REDIS_TLS') === 'true';
    }

    this.client = new Redis({
      host,
      port,
      password,
      ...(tls ? { tls: {} } : {}),
      // Stop retrying after 5 attempts to avoid hammering Upstash when limit is reached
      retryStrategy: (times) => {
        if (times > 5) {
          this.logger.warn(
            'Redis retry limit reached (5 attempts). Giving up to conserve Upstash quota.',
          );
          return null; // Stop retrying
        }
        return Math.min(times * 50, 2000);
      },
      maxRetriesPerRequest: null, // Required by BullMQ
      // Disable lazy connect so we don't hammer Upstash on startup
      lazyConnect: true,
    });
  }

  onModuleInit() {
    this.client.on('connect', () => {
      this.logger.log('Redis connected');
    });

    this.client.on('error', (err) => {
      this.logger.error('Redis connection error', err);
    });
  }

  async onModuleDestroy() {
    await this.client.quit();
    this.logger.log('Redis disconnected');
  }

  /**
   * Blacklist a refresh token in Redis with TTL (seconds).
   * Safe-fail: returns without error if Redis is unavailable.
   */
  async blacklistToken(token: string, ttlSeconds: number): Promise<void> {
    try {
      await this.client.set(`bl:${token}`, '1', 'EX', ttlSeconds);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Redis blacklistToken failed (degraded mode): ${msg}`);
    }
  }

  /**
   * Check if a refresh token is blacklisted.
   * Safe-fail: returns false if Redis is unavailable.
   */
  async isTokenBlacklisted(token: string): Promise<boolean> {
    try {
      const result = await this.client.get(`bl:${token}`);
      return result !== null;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(
        `Redis isTokenBlacklisted failed (degraded mode): ${msg}`,
      );
      return false;
    }
  }

  /**
   * Generic set with TTL.
   * Safe-fail: returns without error if Redis is unavailable.
   */
  async set(key: string, value: string, ttlSeconds?: number): Promise<void> {
    try {
      if (ttlSeconds) {
        await this.client.set(key, value, 'EX', ttlSeconds);
      } else {
        await this.client.set(key, value);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Redis set failed (degraded mode): ${msg}`);
    }
  }

  /**
   * Generic get.
   * Safe-fail: returns null if Redis is unavailable.
   */
  async get(key: string): Promise<string | null> {
    try {
      return await this.client.get(key);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Redis get failed (degraded mode): ${msg}`);
      return null;
    }
  }

  /**
   * Generic delete.
   * Safe-fail: returns without error if Redis is unavailable.
   */
  async del(key: string): Promise<void> {
    try {
      await this.client.del(key);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Redis del failed (degraded mode): ${msg}`);
    }
  }
}
