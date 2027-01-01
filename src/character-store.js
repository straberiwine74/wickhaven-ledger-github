import { UserError } from './admin.js';
import { characterInput, slotState } from './characters.js';

export const MAX_BONUS_SLOTS=4;
export const characterSchema = [
  `CREATE TABLE IF NOT EXISTS ledger_test_character_accounts (
    guild_id text NOT NULL,player_id text NOT NULL,first_approved_at timestamptz,
    earned_slots integer NOT NULL DEFAULT 2 CHECK (earned_slots BETWEEN 2 AND 4),
    PRIMARY KEY (guild_id,player_id))`,
  `CREATE TABLE IF NOT EXISTS ledger_test_characters (
    guild_id text NOT NULL,player_id text NOT NULL,name_key text NOT NULL,name text NOT NULL,
    sheet_id text NOT NULL,sheet_url text NOT NULL,stats_url text NOT NULL,sample_url text NOT NULL,
    stat_set integer NOT NULL,resources text NOT NULL,
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
    approved_at timestamptz,submitted_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (guild_id,player_id,name_key),UNIQUE (guild_id,sheet_id))`,
  `CREATE TABLE IF NOT EXISTS ledger_test_character_reviews (
    guild_id text NOT NULL,request_id text NOT NULL,player_id text NOT NULL,name_key text NOT NULL,
    moderator_id text NOT NULL,decision text NOT NULL,note text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY (guild_id,request_id))`,
  `ALTER TABLE ledger_test_characters ADD COLUMN IF NOT EXISTS revision integer NOT NULL DEFAULT 1`,
  `ALTER TABLE ledger_test_characters ADD COLUMN IF NOT EXISTS needs_publish boolean NOT NULL DEFAULT true`,
  `CREATE TABLE IF NOT EXISTS ledger_test_review_posts (
    guild_id text NOT NULL,player_id text NOT NULL,name_key text NOT NULL,
    thread_id text NOT NULL,message_id text NOT NULL,last_ping_revision integer NOT NULL DEFAULT 0,
    PRIMARY KEY (guild_id,player_id,name_key))`,
  `ALTER TABLE ledger_test_review_posts ADD COLUMN IF NOT EXISTS presentation_version integer NOT NULL DEFAULT 0`,
  `CREATE TABLE IF NOT EXISTS ledger_test_character_notifications (
    guild_id text NOT NULL,request_id text NOT NULL,player_id text NOT NULL,name_key text NOT NULL,
    status text NOT NULL DEFAULT 'pending',attempts integer NOT NULL DEFAULT 0,
    next_attempt timestamptz NOT NULL DEFAULT now(),delivered_at timestamptz,last_error text,
    PRIMARY KEY (guild_id,request_id))`,
  `INSERT INTO ledger_test_character_notifications (guild_id,request_id,player_id,name_key)
    SELECT r.guild_id,r.request_id,r.player_id,r.name_key FROM ledger_test_character_reviews r
    JOIN ledger_test_characters c USING (guild_id,player_id,name_key)
    WHERE r.decision='rejected' AND c.status='rejected' AND NOT EXISTS (
      SELECT 1 FROM ledger_test_character_reviews newer WHERE newer.guild_id=r.guild_id AND newer.player_id=r.player_id AND newer.name_key=r.name_key
      AND (newer.created_at>r.created_at OR (newer.created_at=r.created_at AND newer.request_id>r.request_id)))
    ON CONFLICT DO NOTHING`,
  // Retirement: a retired or deceased character keeps its record but no longer uses a slot.
  `ALTER TABLE ledger_test_characters DROP CONSTRAINT IF EXISTS ledger_test_characters_status_check`,
  `ALTER TABLE ledger_test_characters ADD CONSTRAINT ledger_test_characters_status_check CHECK (status IN ('pending','approved','rejected','retired'))`,
  `ALTER TABLE ledger_test_characters ADD COLUMN IF NOT EXISTS retired_at timestamptz`,
  `ALTER TABLE ledger_test_characters ADD COLUMN IF NOT EXISTS fate text`,
  `ALTER TABLE ledger_test_characters ADD COLUMN IF NOT EXISTS retire_reason text`,
  // Staff-granted slots sit on top of earned slots and never change the unlock clock.
  `ALTER TABLE ledger_test_character_accounts ADD COLUMN IF NOT EXISTS bonus_slots integer NOT NULL DEFAULT 0 CHECK (bonus_slots BETWEEN 0 AND ${MAX_BONUS_SLOTS})`,
  `CREATE TABLE IF NOT EXISTS ledger_test_slot_grants (
    guild_id text NOT NULL,request_id text NOT NULL,player_id text NOT NULL,moderator_id text NOT NULL,
    change integer NOT NULL,bonus_after integer NOT NULL,reason text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY (guild_id,request_id))`
];
export const RETIRE_MIN_DAYS=14;

async function accountLock(db,guildId,playerId) {
  await db.query('INSERT INTO ledger_test_character_accounts (guild_id,player_id) VALUES ($1,$2) ON CONFLICT DO NOTHING',[guildId,playerId]);
  return (await db.query('SELECT * FROM ledger_test_character_accounts WHERE guild_id=$1 AND player_id=$2 FOR UPDATE',[guildId,playerId])).rows[0];
}
async function progress(db,guildId,playerId,account,now) {
  const counts = (await db.query('SELECT COALESCE(sum(ap),0)::integer AS total, count(*) FILTER (WHERE ap>0)::integer AS active FROM ledger_test_days WHERE guild_id=$1 AND player_id=$2',[guildId,playerId])).rows[0];
  const state = slotState(account.first_approved_at,account.earned_slots,counts.total,counts.active,now,account.bonus_slots);
  if (state.earned > account.earned_slots) await db.query('UPDATE ledger_test_character_accounts SET earned_slots=$3 WHERE guild_id=$1 AND player_id=$2',[guildId,playerId,state.earned]);
  return state;
}

export class CharacterStore {
  constructor(pool) { this.pool=pool; }
  async submit(guildId,playerId,input) {
    const c=characterInput(input,guildId);
    const db=await this.pool.connect();
    try {
      await db.query('BEGIN');
      await accountLock(db,guildId,playerId);
      const prior=(await db.query('SELECT status FROM ledger_test_characters WHERE guild_id=$1 AND player_id=$2 AND name_key=$3',[guildId,playerId,c.nameKey])).rows[0];
      if (prior?.status==='approved') throw new UserError('That character is already approved. To change it, open `/ledger` → **Characters** and choose **Respec**.');
      if (prior?.status==='retired') throw new UserError('That character is retired. Ask staff if you want to bring them back.');
      await db.query(`INSERT INTO ledger_test_characters (guild_id,player_id,name_key,name,sheet_id,sheet_url,stats_url,sample_url,stat_set,resources)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT (guild_id,player_id,name_key)
        DO UPDATE SET name=EXCLUDED.name,sheet_id=EXCLUDED.sheet_id,sheet_url=EXCLUDED.sheet_url,stats_url=EXCLUDED.stats_url,sample_url=EXCLUDED.sample_url,stat_set=EXCLUDED.stat_set,resources=EXCLUDED.resources,status='pending',submitted_at=now(),revision=ledger_test_characters.revision+1,needs_publish=true`,
      [guildId,playerId,c.nameKey,c.name,c.sheetId,c.sheet,c.stats,c.sample,c.set,c.resources]);
      await db.query('COMMIT'); return c;
    } catch(e) {await db.query('ROLLBACK'); if(e.code==='23505') throw new UserError('That sheet is already submitted under another character or player. Ask staff to review it.'); throw e;}
    finally{db.release();}
  }
  async list(guildId,playerId) {
    return (await this.pool.query(`SELECT c.name,c.name_key,c.status,c.approved_at,
      (SELECT r.note FROM ledger_test_character_reviews r WHERE r.guild_id=c.guild_id AND r.player_id=c.player_id AND r.name_key=c.name_key
       ORDER BY r.created_at DESC,r.request_id DESC LIMIT 1) AS review_note
      FROM ledger_test_characters c WHERE c.guild_id=$1 AND c.player_id=$2 ORDER BY c.submitted_at`,[guildId,playerId])).rows;
  }
  // Every submission waiting for staff, oldest first.
  async pending(guildId) {
    return (await this.pool.query("SELECT player_id,name,name_key,submitted_at FROM ledger_test_characters WHERE guild_id=$1 AND status='pending' ORDER BY submitted_at,name_key",[guildId])).rows;
  }
  async review(guildId,playerId,name) {
    const c=(await this.pool.query('SELECT * FROM ledger_test_characters WHERE guild_id=$1 AND player_id=$2 AND name_key=$3',[guildId,playerId,name.trim().toLowerCase()])).rows[0];
    if(!c) throw new UserError('No submission with that name was found for this player.');
    return c;
  }
  async resubmit(guildId,playerId,name,expectedRevision){
    const db=await this.pool.connect();
    try{
      await db.query('BEGIN');await accountLock(db,guildId,playerId);
      const c=(await db.query('SELECT * FROM ledger_test_characters WHERE guild_id=$1 AND player_id=$2 AND name_key=$3',[guildId,playerId,name.trim().toLowerCase()])).rows[0];
      if(!c)throw new UserError('No submission with that name belongs to your account.');
      if(c.status!=='rejected')throw new UserError('Resubmission is available only after staff request changes.');
      if(expectedRevision!==undefined&&c.revision!==expectedRevision)throw new UserError('This review changed. Refresh the review post before resubmitting.');
      await db.query("UPDATE ledger_test_characters SET status='pending',approved_at=NULL,revision=revision+1,needs_publish=true,submitted_at=now() WHERE guild_id=$1 AND player_id=$2 AND name_key=$3",[guildId,playerId,c.name_key]);
      await db.query('COMMIT');return {name:c.name,revision:c.revision+1};
    }catch(e){await db.query('ROLLBACK');throw e;}finally{db.release();}
  }
  // Player retires their own approved character. Retired needs 14 days since approval;
  // a death in play (deceased) can be recorded any time. Frees the character slot.
  async retire(guildId,playerId,name,{fate='retired',reason='',now=new Date()}={}) {
    if(!['retired','deceased'].includes(fate)) throw new UserError('Choose Retired or Deceased.');
    reason=String(reason??'').trim();
    if(reason.length>300) throw new UserError('Keep the note under 300 characters.');
    const db=await this.pool.connect();
    try{
      await db.query('BEGIN');await accountLock(db,guildId,playerId);
      const c=(await db.query('SELECT * FROM ledger_test_characters WHERE guild_id=$1 AND player_id=$2 AND name_key=$3 FOR UPDATE',[guildId,playerId,name.trim().toLowerCase()])).rows[0];
      if(!c) throw new UserError('No character with that name belongs to your account. Check `/ledger` → **Characters**.');
      if(c.status==='retired') throw new UserError(`${c.name} is already retired.`);
      if(c.status!=='approved') throw new UserError('Only approved characters can be retired. A pending submission can simply be left unsubmitted.');
      const days=(now-new Date(c.approved_at))/86400000;
      if(fate==='retired'&&days<RETIRE_MIN_DAYS){
        const left=Math.ceil(RETIRE_MIN_DAYS-days);
        throw new UserError(`Characters need two weeks of play before retiring. ${c.name} can retire in ${left} day${left===1?'':'s'}. If they died in play, choose Deceased instead.`);
      }
      await db.query("UPDATE ledger_test_characters SET status='retired',retired_at=$4,fate=$5,retire_reason=$6 WHERE guild_id=$1 AND player_id=$2 AND name_key=$3",[guildId,playerId,c.name_key,now,fate,reason||null]);
      await db.query('COMMIT');
      return {name:c.name,fate,reason,sheet:c.sheet_url,approvedAt:c.approved_at,days:Math.floor(days)};
    }catch(e){await db.query('ROLLBACK');throw e;}finally{db.release();}
  }
  async slots(guildId,playerId,now=new Date()) {
    const db=await this.pool.connect();
    try {
      await db.query('BEGIN');
      const account=await accountLock(db,guildId,playerId);
      const state=await progress(db,guildId,playerId,account,now);
      const approved=(await db.query("SELECT count(*)::integer AS count FROM ledger_test_characters WHERE guild_id=$1 AND player_id=$2 AND status='approved'",[guildId,playerId])).rows[0].count;
      await db.query('COMMIT'); return {...state,approved};
    }catch(e){await db.query('ROLLBACK');throw e;}finally{db.release();}
  }
  // Staff grant (or take back) bonus character slots. Recorded with who, why and when.
  async grantSlots({guildId,playerId,moderatorId,requestId,change,reason,now=new Date()}) {
    if(!Number.isInteger(change)||change===0||Math.abs(change)>2) throw new UserError('Change slots by -2 to +2, excluding zero.');
    reason=String(reason??'').trim();
    if(reason.length<5||reason.length>300) throw new UserError('Provide a reason of 5–300 characters.');
    const db=await this.pool.connect();
    try{
      await db.query('BEGIN');
      const account=await accountLock(db,guildId,playerId);
      const prior=(await db.query('SELECT bonus_after FROM ledger_test_slot_grants WHERE guild_id=$1 AND request_id=$2',[guildId,requestId])).rows[0];
      if(prior){await db.query('ROLLBACK');return {duplicate:true,...await this.slots(guildId,playerId,now)};}
      const bonus=account.bonus_slots+change;
      if(bonus<0) throw new UserError(`That player only has ${account.bonus_slots} bonus slot${account.bonus_slots===1?'':'s'} to remove.`);
      if(bonus>MAX_BONUS_SLOTS) throw new UserError(`Bonus slots top out at ${MAX_BONUS_SLOTS}. They have ${account.bonus_slots} now.`);
      const state=await progress(db,guildId,playerId,account,now);
      const used=(await db.query("SELECT count(*)::integer AS count FROM ledger_test_characters WHERE guild_id=$1 AND player_id=$2 AND status='approved'",[guildId,playerId])).rows[0].count;
      if(change<0&&used>state.earned+bonus) throw new UserError(`They have ${used} approved characters, so they'd be over the limit. Retire one first.`);
      await db.query('UPDATE ledger_test_character_accounts SET bonus_slots=$3 WHERE guild_id=$1 AND player_id=$2',[guildId,playerId,bonus]);
      await db.query('INSERT INTO ledger_test_slot_grants (guild_id,request_id,player_id,moderator_id,change,bonus_after,reason) VALUES ($1,$2,$3,$4,$5,$6,$7)',[guildId,requestId,playerId,moderatorId,change,bonus,reason]);
      await db.query('COMMIT');
      return {duplicate:false,...state,bonus,unlocked:state.earned+bonus,approved:used};
    }catch(e){await db.query('ROLLBACK');throw e;}finally{db.release();}
  }
  async decide({guildId,playerId,name,moderatorId,requestId,decision,note,now=new Date(),expectedRevision}) {
    if(!['approved','rejected'].includes(decision)) throw new UserError('Invalid review decision.');
    note=note.trim();
    if(note.length<5||note.length>300) throw new UserError('Provide a review note of 5–300 characters.');
    const key=name.trim().toLowerCase();
    const db=await this.pool.connect();
    try{
      await db.query('BEGIN');
      const account=await accountLock(db,guildId,playerId);
      const prior=(await db.query('SELECT decision FROM ledger_test_character_reviews WHERE guild_id=$1 AND request_id=$2',[guildId,requestId])).rows[0];
      if(prior){await db.query('ROLLBACK');return {duplicate:true,decision:prior.decision};}
      const c=(await db.query('SELECT * FROM ledger_test_characters WHERE guild_id=$1 AND player_id=$2 AND name_key=$3',[guildId,playerId,key])).rows[0];
      if(!c) throw new UserError('That player has no submission with that name.');
      if(expectedRevision!==undefined&&c.revision!==expectedRevision)throw new UserError('This submission changed after the review was opened. Review the latest post before deciding.');
      if(c.status!=='pending'&&!(decision==='rejected'&&c.status==='approved')) throw new UserError(c.status==='rejected'?'Changes were requested. The player must resubmit before approval.':`That submission is already ${c.status}.`);
      if(decision==='approved') {
        const state=await progress(db,guildId,playerId,account,now);
        const used=(await db.query("SELECT count(*)::integer AS count FROM ledger_test_characters WHERE guild_id=$1 AND player_id=$2 AND status='approved'",[guildId,playerId])).rows[0].count;
        if(used>=state.unlocked) throw new UserError(`No available character slot: ${used}/${state.unlocked} used. The player can see their slots in \`/ledger\` → **Characters**.`);
        await db.query('UPDATE ledger_test_character_accounts SET first_approved_at=COALESCE(first_approved_at,$3) WHERE guild_id=$1 AND player_id=$2',[guildId,playerId,now]);
      }
      await db.query('UPDATE ledger_test_characters SET status=$4,approved_at=$5,needs_publish=true WHERE guild_id=$1 AND player_id=$2 AND name_key=$3',[guildId,playerId,key,decision,decision==='approved'?now:null]);
      await db.query('INSERT INTO ledger_test_character_reviews (guild_id,request_id,player_id,name_key,moderator_id,decision,note) VALUES ($1,$2,$3,$4,$5,$6,$7)',[guildId,requestId,playerId,key,moderatorId,decision,note]);
      if(decision==='rejected')await db.query('INSERT INTO ledger_test_character_notifications (guild_id,request_id,player_id,name_key) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING',[guildId,requestId,playerId,key]);
      await db.query('COMMIT');return {duplicate:false,decision,name:c.name};
    }catch(e){await db.query('ROLLBACK');throw e;}finally{db.release();}
  }
}
