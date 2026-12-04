// Reservation books stay in integer minor currency units / exact asset atoms.
function reservations(db,walletId,excludeId=null){
 const result={cash:0n,inventory:new Map()};if(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='sim_pending_orders'").get())return result;
 const group=excludeId?db.prepare('SELECT oco_group FROM sim_pending_orders WHERE id=? AND wallet_id=?').get(excludeId,walletId)?.oco_group:null;
 const rows=db.prepare("SELECT id,product_id,oco_group,reserved_cash,reserved_atoms FROM sim_pending_orders WHERE wallet_id=? AND status IN ('working','triggered','blocked') AND id<>? AND (? IS NULL OR oco_group IS NULL OR oco_group<>?)").all(walletId,excludeId||'',group||null,group||null),groups=new Map();
 for(const row of rows){const key=row.oco_group||row.id,old=groups.get(key)||{cash:0n,atoms:0n,product:row.product_id};old.cash=BigInt(row.reserved_cash)>old.cash?BigInt(row.reserved_cash):old.cash;old.atoms=BigInt(row.reserved_atoms)>old.atoms?BigInt(row.reserved_atoms):old.atoms;groups.set(key,old);}
 for(const g of groups.values()){result.cash+=g.cash;result.inventory.set(g.product,(result.inventory.get(g.product)||0n)+g.atoms);}return result;
}
module.exports={reservations};
