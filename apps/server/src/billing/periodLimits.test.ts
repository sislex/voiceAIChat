import { expect, it } from 'vitest'
import { calendarPeriods, exhaustedPeriod, periodBalances } from './periodLimits.js'

const day = { startsAt: Date.parse('2024-02-28T21:00Z'), timeZone:'Europe/Minsk', limitMicroUsd:100000, spentMicroUsd:0 }
it('uses local Monday and includes leap day',()=>{
  const {week,month}=calendarPeriods(day)
  expect(week.startsAt).toBe(Date.parse('2024-02-25T21:00Z'))
  expect(month.resetsAt).toBe(Date.parse('2024-02-29T21:00Z'))
  expect(month.limitMicroUsd).toBe(2900000)
})
it('refuses missing usage amounts', async()=>{
  await expect(periodBalances({url:'https://billing.test', publicFetchImpl:async()=>Response.json({})},
    {},day,day.startsAt)).rejects.toThrow()
})
it.each([699999,700000,3100001])('checks settled spending at %i',async spent=>{
  const today={...day,startsAt:Date.now(),timeZone:'UTC'}
  const {month}=calendarPeriods(today)
  const reason=await exhaustedPeriod({url:'https://billing.test',publicFetchImpl:async input=>{
    const url=new URL(String(input))
    if (url.pathname.endsWith('/account')) return Response.json({tenantId:'t',dailyUser:today})
    return Response.json({from:Number(url.searchParams.get('from')),to:Number(url.searchParams.get('to')),actualMicroUsd:spent})
  }},'Bearer test','t')
  expect(reason).toBe(spent>=month.limitMicroUsd?'monthly_user_budget_exhausted':spent>=700000?'weekly_user_budget_exhausted':undefined)
})

it('rejects a user who reached the daily threshold via the workspace model API', async()=>{
  const reason=await exhaustedPeriod({url:'https://billing.test',publicFetchImpl:async()=>Response.json({
    tenantId:'t',dailyUser:{...day,startsAt:Date.now()}
  })},'Bearer test','t',{ login:'alice',spend:async login=>login==='alice'?100000:0 })
  expect(reason).toBe('daily_user_budget_exhausted')
})
