import {BadRequestException,Body,Controller,Get,Post,Req} from '@nestjs/common';
import {demand} from './access';
const engine=require('../engine/gold-options.cjs'),{tehranDay}=require('../engine/live-origin.cjs');
@Controller('gold-options')
export class GoldOptionsController{
 @Get() metadata(@Req() req:any){demand(req.user,'gold_options.read');return {schema:'iran_gold_options_1',scope:'Iranian gold-fund unit options',exerciseStyle:'European only',sources:engine.sources,quoteSource:'manual',maxLegs:4,day:tehranDay()};}
 @Post('analyze') analyze(@Req() req:any,@Body() body:any){demand(req.user,'gold_options.read');try{return engine.analyze(body,tehranDay());}catch(e){if((e as Error).message==='INVALID_OPTION_INPUT')throw new BadRequestException('مشخصات قرارداد، قیمت‌ها، تاریخ سررسید و واحدهای ورودی را بررسی کنید.');throw e;}}
}
