import {BadRequestException,Controller,Get,Inject,NotFoundException,Param,Query,Req,Res} from '@nestjs/common';
import type {Response} from 'express';
import {Db} from './db';
import {Require} from './access';
import type {AuthRequest} from './auth';
const releases=require('../engine/releases.cjs');
@Controller('changes')
@Require('changes.read')
export class ChangesController{
 constructor(@Inject(Db) private db:Db){}
 @Get() list(@Req() req:AuthRequest,@Query('before') before?:string){if(before&&(!/^[A-Za-z0-9_-]+$/.test(before)||before.length>300))throw new BadRequestException('صفحهٔ تاریخچه معتبر نیست.');try{return releases.list(this.db.sql,req.user,{before});}catch{throw new BadRequestException('صفحهٔ تاریخچه معتبر نیست.');}}
 @Get(':release/images/:id') image(@Req() req:AuthRequest,@Param('release') release:string,@Param('id') id:string,@Res() res:Response){const data=releases.image(this.db.sql,req.user,release,id);if(!data)throw new NotFoundException('تصویر در دسترس نیست.');res.setHeader('Content-Type','image/png');res.setHeader('Cache-Control','private, no-store');res.setHeader('X-Content-Type-Options','nosniff');res.send(data);}
}
