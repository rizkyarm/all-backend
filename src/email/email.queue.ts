import { Injectable, Logger } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';

export interface SendEmailPayload {
  to: string;
  subject: string;
  template: string;
  context?: Record<string, any>;
}

@Injectable()
export class EmailQueue {
  private readonly logger = new Logger(EmailQueue.name);

  constructor(@InjectQueue('email') private readonly emailQueue: Queue) {}

  /**
   * Adds a welcome email job to the queue
   */
  async addWelcomeEmailJob(payload: SendEmailPayload) {
    this.logger.log(`Queueing ${payload.template} email to ${payload.to}`);
    // Use a deterministic jobId per recipient to avoid enqueueing duplicate
    // welcome emails when registrations are spammed. This reduces Redis
    // request volume by preventing many duplicate job entries.
    const jobId = `welcome:${payload.to}`;

    try {
      const existing = await this.emailQueue.getJob(jobId);
      if (existing) {
        this.logger.log(
          `Welcome email job already exists for ${payload.to}, skipping enqueue`,
        );
        return;
      }
    } catch (err) {
      // If getJob fails for any reason, continue to add the job rather than
      // blocking user flows — failure here is non-fatal.
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(
        `Failed to check existing job for ${payload.to}: ${msg}`,
      );
    }

    try {
      await this.emailQueue.add('send-welcome-email', payload, {
        jobId,
        attempts: 3, // Retry up to 3 times
        backoff: {
          type: 'exponential',
          delay: 5000, // Wait 5s before first retry
        },
        removeOnComplete: true, // Keep Redis clean
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(
        `Failed to enqueue welcome email job (degraded mode): ${msg}`,
      );
    }
  }
}
