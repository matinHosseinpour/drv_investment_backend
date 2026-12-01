import {Injectable,OnApplicationShutdown} from '@nestjs/common';
import {storage} from './config';
const {openStore}=require('../tools/store.cjs');
@Injectable()
export class Db implements OnApplicationShutdown{
 readonly sql:any=openStore(storage);
 get(key:string){return this.sql.prepare('SELECT value FROM settings WHERE key=?').get(key)?.value;}
 set(key:string,value:string){this.sql.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key,value);}
 onApplicationShutdown(){this.sql.close();}
}
