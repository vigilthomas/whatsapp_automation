import { describe, expect, it } from 'vitest'
import { suggestTemplateValues, type AutofillContext } from './template-autofill'

const ctx: AutofillContext = {
  contact: { name: 'Asha Menon', phone: '+919876543210', email: 'asha@example.com' },
  appointment: {
    starts_at: '2026-11-22T04:30:00Z', // 10:00 in Kolkata
    service: 'Root canal',
    doctor: 'Dr. Neha',
    branch: 'Edapally',
  },
  business: 'Dr.32 Dental Clinic',
  tz: 'Asia/Kolkata',
  locale: 'en-GB',
}

describe('suggestTemplateValues', () => {
  it('fills contact details by placeholder name', () => {
    expect(suggestTemplateValues(['name', 'first_name', 'phone', 'email'], true, ctx)).toEqual([
      'Asha Menon',
      'Asha',
      '+919876543210',
      'asha@example.com',
    ])
  })
  it("fills booking details from the contact's next booking, in the business timezone", () => {
    expect(suggestTemplateValues(['time', 'service', 'doctor', 'branch', 'business_name'], true, ctx)).toEqual([
      '10:00',
      'Root canal',
      'Dr. Neha',
      'Edapally',
      'Dr.32 Dental Clinic',
    ])
  })
  it('gives the booking date in the business timezone', () => {
    expect(suggestTemplateValues(['appointment_date'], true, ctx)[0]).toMatch(/22/)
  })
  it('accepts common spellings: customer_name, patient_name, stylist, clinic', () => {
    expect(suggestTemplateValues(['customer_name', 'patient_name', 'stylist', 'clinic'], true, ctx)).toEqual([
      'Asha Menon',
      'Asha Menon',
      'Dr. Neha',
      'Dr.32 Dental Clinic',
    ])
  })
  it('leaves unknown names and booking fields with no booking empty', () => {
    expect(suggestTemplateValues(['token_num', 'time'], true, { ...ctx, appointment: null })).toEqual(['', ''])
    // The booking's token (075), under any of its usual names.
    const withToken = { ...ctx, appointment: { ...ctx.appointment!, token: 'DTC-ALU-26-0001' } }
    expect(suggestTemplateValues(['token', 'Token No', 'token_num'], true, withToken)).toEqual(['DTC-ALU-26-0001', 'DTC-ALU-26-0001', 'DTC-ALU-26-0001'])
  })
  it('leaves numbered placeholders empty: {{1}} could mean anything', () => {
    expect(suggestTemplateValues(['1', '2'], false, ctx)).toEqual(['', ''])
  })
  it('falls back to the phone when the contact has no name', () => {
    expect(suggestTemplateValues(['name'], true, { ...ctx, contact: { name: null, phone: '+91 1', email: null } })).toEqual([
      '+91 1',
    ])
  })
})

describe('fillTemplateParams', () => {
  it('uses a configured value first, then the suggestion, in the template order', async () => {
    const { fillTemplateParams } = await import('./template-autofill')
    expect(fillTemplateParams(['name', 'time', 'token_num'], { token_num: 'A7', name: ' ' }, ['Asha', '10:00', ''])).toEqual({
      params: ['Asha', '10:00', 'A7'],
      missing: [],
    })
  })
  it('reports placeholders nothing could fill', async () => {
    const { fillTemplateParams } = await import('./template-autofill')
    expect(fillTemplateParams(['name', 'token_num'], undefined, ['Asha', ''])).toEqual({
      params: ['Asha', ''],
      missing: ['token_num'],
    })
  })
})

describe('defaultFieldFor', () => {
  it('maps contact-ish names to the broadcast contact fields', async () => {
    const { defaultFieldFor } = await import('./template-autofill')
    expect(['name', 'customer_name', 'phone', 'email', 'company', 'time', '1'].map(defaultFieldFor)).toEqual([
      'name',
      'name',
      'phone',
      'email',
      'company',
      null,
      null,
    ])
  })
})
