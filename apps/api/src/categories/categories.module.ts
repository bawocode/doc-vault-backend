import { Module } from '@nestjs/common';
import { CategoriesController, TagsController } from './categories.controller.js';

@Module({ controllers: [CategoriesController, TagsController] })
export class CategoriesModule {}
