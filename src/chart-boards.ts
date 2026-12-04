import {Controller,Get,HttpException,Inject,Injectable,Put,Req} from '@nestjs/common';
import {Db} from './db';
const {ChartBoards,BoardError}=require('../engine/chart-boards.cjs');
const messages:Record<string,string>={INVALID_BOARD_REQUEST:'درخواست چیدمان معتبر نیست.',INVALID_COLUMNS:'برای هر بخش یک یا دو ستون انتخاب کنید.',INVALID_RESOURCE:'این بازار ثبت نشده است.',RESOURCE_FORBIDDEN:'دسترسی این نمودار برای حساب شما فعال نیست.',BOARD_CHANGED:'چیدمان در پنجره یا دستگاه دیگری تغییر کرده است؛ نسخهٔ تازه دریافت شد. دوباره انتخاب کنید.',IDEMPOTENCY_CONFLICT:'شناسهٔ ذخیره متعلق به درخواست دیگری است.',BOARD_LIMIT:'حداکثر ۱۶ بخش در صفحهٔ شخصی.',SECTION_NOT_FOUND:'این بخش دیگر وجود ندارد.',CHART_NOT_FOUND:'این نمودار پیدا نشد.',SECTION_FULL:'این بخش جای خالی ندارد؛ بخش تازه یا دو ستون انتخاب کنید.',PREFERENCES_FORBIDDEN:'دسترسی تنظیم این عوامل فعال نیست.',INVALID_PREFERENCES:'انتخاب عوامل معتبر نیست.'};
@Injectable()
export class ChartBoardsService{
 private store:any;
 constructor(@Inject(Db) db:Db){this.store=new ChartBoards(db.sql);}
 call(method:'view'|'change',user:any,body?:any){try{return this.store[method](user,body);}catch(e){if(e instanceof BoardError)throw new HttpException({message:messages[(e as any).code]||'ذخیرهٔ چیدمان انجام نشد.',code:(e as any).code},(e as any).status);throw e;}}
}
@Controller('chart-board')
export class ChartBoardsController{
 constructor(@Inject(ChartBoardsService) private service:ChartBoardsService){}
 @Get() get(@Req() req:any){return this.service.call('view',req.user);}
 @Put() change(@Req() req:any){return this.service.call('change',req.user,req.body);}
}
