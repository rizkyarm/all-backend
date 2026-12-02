import {
  Injectable,
  OnModuleInit,
  OnModuleDestroy,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaClient } from '../generated/prisma/client.js';
import { PrismaPg } from '@prisma/adapter-pg';
import pg from 'pg';

@Injectable()
export class PrismaService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PrismaService.name);
  private readonly pool: pg.Pool;
  public readonly client: PrismaClient;

  constructor(private readonly configService: ConfigService) {
    const connectionString = this.buildConnectionString();
    const isLocal =
      connectionString.includes('localhost') ||
      connectionString.includes('127.0.0.1') ||
      connectionString.includes('@postgres:'); 
    this.pool = new pg.Pool({
      connectionString,
      max: 5, 
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
      ...(!isLocal ? { ssl: { rejectUnauthorized: false } } : {}),
    });

    this.pool.on('error', (err) => {
      this.logger.error(`Unexpected PostgreSQL pool error: ${err.message}`);
    });

    const adapter = new PrismaPg(this.pool);

    this.client = new PrismaClient({ adapter });
  }

  async onModuleInit() {
    await this.client.$connect();
    this.logger.log('Prisma connected to the database');
  }

  async onModuleDestroy() {
    await this.client.$disconnect();
    await this.pool.end();
    this.logger.log('Prisma disconnected from the database');
  }

  /**
   * Build PostgreSQL connection string.
   */
  private buildConnectionString(): string {
    const databaseUrl = this.configService.get<string>('DATABASE_URL');
    if (databaseUrl) {
      return databaseUrl;
    }

    // Fallback: construct from individual vars
    const host = this.configService.get<string>('DB_HOST');
    const port = this.configService.get<number>('DB_PORT');
    const username = this.configService.get<string>('DB_USERNAME');
    const password = this.configService.get<string>('DB_PASSWORD');
    const database = this.configService.get<string>('DB_DATABASE');

    return `postgresql://${username}:${password}@${host}:${port}/${database}?schema=public&sslmode=require`;
  }
}
