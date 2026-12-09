import { Global, Module } from '@nestjs/common';
import { MailService } from './mail.service.js';
import { SecurityNotifier } from './security-notifier.service.js';

@Global()
@Module({ providers: [MailService, SecurityNotifier], exports: [MailService, SecurityNotifier] })
export class MailModule {}
