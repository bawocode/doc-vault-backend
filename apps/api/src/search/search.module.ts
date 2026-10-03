import { Module } from '@nestjs/common';
import { LexicalIndex, PostgresLexicalIndex } from './lexical-index.js';
import { SearchController } from './search.controller.js';

@Module({
  controllers: [SearchController],
  providers: [{ provide: LexicalIndex, useClass: PostgresLexicalIndex }],
})
export class SearchModule {}
