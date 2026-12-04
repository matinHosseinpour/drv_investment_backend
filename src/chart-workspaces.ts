import {BadRequestException,ConflictException,Controller,Delete,ForbiddenException,Get,Inject,Injectable,NotFoundException,Param,Put,Query,Req} from '@nestjs/common';
import {Db} from './db';
const {ChartWorkspaces}=require('../engine/chart-workspaces.cjs');
@Injectable()
export class ChartWorkspacesService{
 readonly store:any;constructor(@Inject(Db) db:Db){this.store=new ChartWorkspaces(db.sql);}
 call(method:string,...args:any[]){try{return this.store[method](...args);}catch(e:any){if(e.code==='PERMISSION_DENIED')throw new ForbiddenException('دسترسی ترسیم برای این بازار فعال نیست.');if(e.code==='NOT_FOUND')throw new NotFoundException('چیدمان پیدا نشد.');if(e.code==='REVISION_CONFLICT')throw new ConflictException('چیدمان در دستگاه دیگری تغییر کرده است؛ پیش از ذخیره دوباره بارگیری کنید.');if(e.code)throw new BadRequestException('چیدمان معتبر نیست: '+e.code);throw e;}}
}
@Controller('chart-workspaces/:resource')
export class ChartWorkspacesController{
 constructor(@Inject(ChartWorkspacesService) private workspaces:ChartWorkspacesService){}
 @Get() list(@Req() req:any,@Param('resource') resource:string,@Query('surface') surface:string){return this.workspaces.call('list',req.user,resource,surface);}
 @Get(':id') get(@Req() req:any,@Param('resource') resource:string,@Param('id') id:string,@Query('surface') surface:string){return this.workspaces.call('get',req.user,resource,surface,id);}
 @Put(':id') save(@Req() req:any,@Param('resource') resource:string,@Param('id') id:string,@Query('surface') surface:string){return this.workspaces.call('save',req.user,resource,surface,id,req.body);}
 @Delete(':id') remove(@Req() req:any,@Param('resource') resource:string,@Param('id') id:string,@Query('surface') surface:string){return this.workspaces.call('remove',req.user,resource,surface,id,req.body?.expectedRevision);}
}
