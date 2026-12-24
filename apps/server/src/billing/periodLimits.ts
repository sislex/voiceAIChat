import type { BillingPublicTransport } from '../billingBridge.js'

interface DailyBalance {
  startsAt: number
  timeZone: string
  limitMicroUsd: number
  spentMicroUsd: number
}

function amount(value:number) {
  if (!Number.isSafeInteger(value) || value < 0) throw Error('invalid_billing_amount')
  return value
}

// Find the first instant of the local date, including zones that skip midnight.
export function calendarPeriods(day:DailyBalance) {
  const format = new Intl.DateTimeFormat('en-US', {timeZone:day.timeZone,year:'numeric',month:'numeric',day:'numeric'})
  const dateKey = (time:number) => {
    const parts = Object.fromEntries(format.formatToParts(time).map(p=>[p.type,Number(p.value)]))
    return Date.UTC(parts.year!,parts.month!-1,parts.day!)
  }
  const midnight = (key:number) => {
    let lo = key - 86400000, hi = key + 86400000
    while (lo < hi) {
      const mid = Math.floor((lo+hi)/2)
      if (dateKey(mid) < key) lo = mid+1
      else hi = mid
    }
    return lo
  }
  const today = new Date(dateKey(day.startsAt))
  const monday = today.getTime() - (today.getUTCDay()+6)%7 * 86400000
  const month = Date.UTC(today.getUTCFullYear(),today.getUTCMonth(),1)
  const next = Date.UTC(today.getUTCFullYear(),today.getUTCMonth()+1,1)
  const period = (start:number,end:number) => ({
    startsAt:midnight(start), resetsAt:midnight(end),
    limitMicroUsd:amount(amount(day.limitMicroUsd)*((end-start)/86400000))
  })
  return {week:period(monday,monday+7*86400000), month:period(month,next)}
}

async function read<T>(transport:BillingPublicTransport, headers:Record<string,string>, path:string) {
  const response = await transport.publicFetchImpl(transport.url+'/api/billing/'+path,
    {method:'GET',headers,redirect:'error',signal:AbortSignal.timeout(10000)})
  if (!response.ok) throw Error('billing_unavailable')
  return await response.json() as T
}

export type LocalSpend = (login:string,from:number,to:number)=>Promise<number>
export async function localBalances(day:DailyBalance, login:string, spend:LocalSpend, now=Date.now()) {
  const {week,month}=calendarPeriods(day)
  const balance=async (start:number,limit:number,minimum=0)=>{
    const spentMicroUsd=Math.max(amount(minimum),amount(await spend(login,start,now)))
    return {spentMicroUsd,remainingMicroUsd:Math.max(0,limit-spentMicroUsd)}
  }
  const [daily,weekly,monthly]=await Promise.all([
    balance(day.startsAt,day.limitMicroUsd,day.spentMicroUsd),
    balance(week.startsAt,week.limitMicroUsd),balance(month.startsAt,month.limitMicroUsd)
  ])
  return {...daily,weekly:{...week,...weekly},monthly:{...month,...monthly}}
}

export async function periodBalances(transport:BillingPublicTransport, headers:Record<string,string>, day:DailyBalance, now=Date.now()) {
  const {week,month}=calendarPeriods(day)
  const balance=async (period:typeof week) => {
    const to=now+1
    if (now<period.startsAt || now>=period.resetsAt) throw Error('invalid_billing_period')
    const report=await read<{from:number;to:number;actualMicroUsd:number}>(transport,headers,'usage?from='+period.startsAt+'&to='+to)
    if (report.from!==period.startsAt || report.to!==to) throw Error('invalid_billing_report')
    const spentMicroUsd=amount(report.actualMicroUsd)
    return {...period,spentMicroUsd,remainingMicroUsd:Math.max(0,period.limitMicroUsd-spentMicroUsd)}
  }
  const [weekly,monthly]=await Promise.all([balance(week),balance(month)])
  return {weekly,monthly}
}

// Run after reservation (the daily policy holds the user's only slot), before dispatch.
export async function exhaustedPeriod(transport:BillingPublicTransport, authorization:string, tenantId:string, local?:{login:string;spend:LocalSpend;limit?:number|undefined}) {
  const headers={authorization,'x-sislexa-tenant-id':tenantId}
  const account=await read<{tenantId:string;dailyUser?:DailyBalance}>(transport,headers,'account')
  if (account.tenantId!==tenantId) throw Error('billing_principal_mismatch')
  if (account.dailyUser===undefined) return
  if (local?.limit!==undefined) account.dailyUser.limitMicroUsd=local.limit
  const balances=local ? await localBalances(account.dailyUser,local.login,local.spend)
    : await periodBalances(transport,headers,account.dailyUser)
  if ('remainingMicroUsd' in balances && balances.remainingMicroUsd===0) return 'daily_user_budget_exhausted'
  const {weekly,monthly}=balances
  if (!monthly.remainingMicroUsd) return 'monthly_user_budget_exhausted'
  if (!weekly.remainingMicroUsd) return 'weekly_user_budget_exhausted'
}
