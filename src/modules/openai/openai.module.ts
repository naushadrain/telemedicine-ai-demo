import { Module } from '@nestjs/common';
import { OpenAiConfig } from './openai.config.js';
import { OpenAiService } from './openai.service.js';
import { AiBudgetService } from './ai-budget.service.js';

@Module({
  providers: [OpenAiConfig, OpenAiService, AiBudgetService],
  exports: [OpenAiService, OpenAiConfig, AiBudgetService],
})
export class OpenAiModule {}
