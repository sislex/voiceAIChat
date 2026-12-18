// Isolated child fixture. Only the test supplies an IPC channel and temporary DB.
import Database from 'better-sqlite3'
import { createSqliteSql } from '@sislexa/identity/storage-sql/sqlite'
import { ReviewRuns } from './reviewRuns.js'

process.once('message',async ({file,chat,id}:{file:string;chat:string;id:string})=>{
  const db=new Database(file,{fileMustExist:true})
  const store=new ReviewRuns(createSqliteSql(db),'alice',chat,'project')
  const lease=await store.claim(id,'crash-case',false)
  if (!lease) throw Error('claim failed')
  lease.data.answers.one='completed before crash'
  lease.data.active=['two']
  lease.data.attempts={one:1,two:1}
  await lease.save()
  const keepAlive=setInterval(()=>void lease.save(),25000)
  keepAlive.ref()
  process.send?.('ready')
})
