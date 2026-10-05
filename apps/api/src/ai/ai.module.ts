import { Module } from '@nestjs/common';
import { ENV } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import { AiUsageService } from './ai-usage.service.js';
import { FakeChatModel } from './fake-chat-model.js';
import { OpenAICompatibleChatModel } from './openai-compatible-chat-model.js';
import type { ChatModel } from './types.js';

export const CHAT_MODEL = Symbol('CHAT_MODEL');

/**
 * Chooses the configured adapter (ADR-0009). Only the fake exists until a provider is chosen; adding
 * one (Anthropic SDK, or an OpenAI-compatible endpoint serving a self-hosted open model) means a new
 * `ChatModel` implementation and an `AI_PROVIDER` value — nothing else changes.
 */
@Module({
  providers: [
    AiUsageService,
    {
      provide: CHAT_MODEL,
      inject: [ENV],
      useFactory: (env: Env): ChatModel => {
        switch (env.AI_PROVIDER) {
          case 'fake':
            return new FakeChatModel();
          case 'openai-compatible':
            return new OpenAICompatibleChatModel({
              baseUrl: env.AI_BASE_URL!,
              model: env.AI_MODEL!,
              apiKey: env.AI_API_KEY,
              extraBody: env.AI_EXTRA_BODY,
            });
        }
      },
    },
  ],
  exports: [CHAT_MODEL, AiUsageService],
})
export class AiModule {}
