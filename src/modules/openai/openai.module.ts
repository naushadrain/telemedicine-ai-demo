import { Module } from '@nestjs/common';
import { OpenAiConfig } from './openai.config.js';
import { OpenAiService } from './openai.service.js';

@Module({
  providers: [OpenAiConfig, OpenAiService],
  exports: [OpenAiService, OpenAiConfig],
})
export class OpenAiModule {}
