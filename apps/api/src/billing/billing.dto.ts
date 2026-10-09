import { ApiProperty } from '@nestjs/swagger';
import { IsString, Length } from 'class-validator';

export class BillingConfigDto {
  @ApiProperty({ example: 'premium_lifetime', description: 'The Play product that removes ads' })
  premiumProductId!: string;
  @ApiProperty({
    description: "Attach to the purchase (setObfuscatedAccountId) so it can't be claimed by another account",
  })
  obfuscatedAccountId!: string;
  @ApiProperty({ enum: ['free', 'premium'] }) plan!: string;
}

export class VerifyPlayPurchaseDto {
  @ApiProperty({ example: 'premium_lifetime' })
  @IsString()
  @Length(1, 100)
  productId!: string;

  @ApiProperty({ description: 'Purchase.getPurchaseToken() from Play Billing' })
  @IsString()
  @Length(1, 1000)
  purchaseToken!: string;
}

export class BillingStatusDto {
  @ApiProperty({ enum: ['free', 'premium'] }) plan!: string;
  @ApiProperty({
    enum: ['purchased', 'pending'],
    description: 'pending: paid by a slow method; premium arrives when it clears',
  })
  state!: string;
}
