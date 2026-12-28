import { z } from 'zod';
import { dateInput } from '../../lib/validation';
import { type SectionKey } from './consultation-section.entity';

const text = (max = 5000) => z.string().trim().max(max).nullable().default(null);
const yesNo = z.enum(['yes', 'no']).nullable().default(null);
const choice = <const T extends readonly [string, ...string[]]>(values: T) =>
  z.enum(values).nullable().default(null);
const flags = <const T extends readonly [string, ...string[]]>(values: T) =>
  z
    .array(z.enum(values))
    .max(values.length)
    .default([])
    .transform((v) => [...new Set(v)]);
const measure = z.coerce.number().positive().max(1000);
const date = dateInput.nullable().default(null);
const required = (message: string) => ({ message, code: 'custom' as const });

function requireWhen<T>(ctx: z.RefinementCtx, condition: boolean, value: T, path: string, message: string) {
  const empty = value === null || value === undefined || (typeof value === 'string' && value.trim() === '');
  if (condition && empty) ctx.addIssue({ ...required(message), path: [path] });
}

export const SHARED_TOPIC_FIELDS = ['discussTopics', 'majorComplaint', 'currentMedications'] as const;
const sharedTopics = {
  discussTopics: text(),
  majorComplaint: text(),
  currentMedications: text(),
};

export const MARITAL_STATUSES = ['single', 'married', 'divorced', 'widowed'] as const;

export const basicInfoSchema = z
  .object({
    name: z.string().trim().min(1).max(150),
    age: z.coerce.number().int().min(0).max(150),
    city: z.string().trim().min(1).max(100),
    country: z.string().trim().min(1).max(100),
    weightKg: measure,
    heightFeet: z.coerce.number().positive().max(10),
    waistCircumference: text(50),
    maritalStatus: z.enum(MARITAL_STATUSES),
    marriedYears: text(50),
    hasKids: yesNo,
    kidsDetails: text(255),
    education: text(500),
    occupation: text(500),
    husbandOccupation: text(150),
  })
  .superRefine((v, ctx) => {
    const partnered = v.maritalStatus !== 'single';
    requireWhen(ctx, partnered, v.marriedYears, 'marriedYears', 'Required unless single');
    requireWhen(ctx, partnered, v.hasKids, 'hasKids', 'Required unless single');
    requireWhen(ctx, v.hasKids === 'yes', v.kidsDetails, 'kidsDetails', 'Required when there are kids');
  })
  .transform((v) =>
    v.maritalStatus === 'single'
      ? { ...v, marriedYears: null, hasKids: null, kidsDetails: null, husbandOccupation: null }
      : v,
  );

export const followUpSchema = z
  .object({
    pgic: choice([
      'very_much_improved',
      'much_improved',
      'minimally_improved',
      'no_change',
      'minimally_worse',
      'much_worse',
      'very_much_worse',
    ]),
    ...sharedTopics,
    beforeVisitNote: text(),
    usingHormoneTherapy: yesNo,
    hormoneTherapySinceLastVisit: choice(['continuous', 'interrupted', 'stopped']),
    interruptionReason: text(),
    stillHavingPeriods: yesNo,
    spottingAfterHrt: yesNo,
    medicalHistoryChanged: yesNo,
    newMedications: yesNo,
    reducedMedications: yesNo,
    stoppedMedications: yesNo,
    improvementCause: choice([
      'hormone_treatment',
      'new_medication',
      'not_sure_both',
      'not_applicable',
      'other',
    ]),
    utiAntibiotics: yesNo,
    adverseEvent: yesNo,
    adverseEventDetails: text(),
    improvementCauseOther: text(1000),
    adverseEventOther: text(),
    cervicalScreeningUpToDate: yesNo,
    breastScreeningUpToDate: yesNo,
    dexaSinceLastVisit: yesNo,
    bloodPressureChecked: yesNo,
  })
  .superRefine((v, ctx) => {
    requireWhen(
      ctx,
      v.hormoneTherapySinceLastVisit === 'interrupted',
      v.interruptionReason,
      'interruptionReason',
      'Required when therapy was interrupted',
    );
    requireWhen(
      ctx,
      v.adverseEvent === 'yes',
      v.adverseEventDetails,
      'adverseEventDetails',
      'Please specify',
    );
  })
  .transform((v) => ({
    ...v,
    improvementCauseOther: v.improvementCause === 'other' ? v.improvementCauseOther : null,
  }));

export const MEDICAL_CONDITIONS = [
  'breast_cancer',
  'endometrial_cancer',
  'ovarian_cancer',
  'brca',
  'lynch_syndrome',
  'other_cancer',
  'hyperthyroidism',
  'hypothyroidism',
  'endometriosis',
  'pms',
  'pcos',
  'diabetes',
  'insulin_resistance',
  'dyslipidemia',
  'nafld',
  'osteopenia',
  'osteoporosis',
  'osteoarthritis',
  'rheumatoid_arthritis',
  'gout',
  'heart_disease',
  'hypertension',
  'dvt',
  'pulmonary_embolism',
  'tia',
  'anxiety',
  'depression',
  'chronic_fatigue_me',
  'pnd',
  'pmdd',
  'migraine',
  'epilepsy',
  'multiple_sclerosis',
  'memory_issues',
  'stroke',
  'lupus_sle',
  'skin_disease',
  'liver_disease',
  'chronic_reflux',
  'celiac_disease',
  'ibs',
  'h_pylori',
  'recurrent_uti',
  'vaginal_infections',
  'std',
  'no_cancer',
  'no_hormonal',
  'no_metabolic',
  'no_musculoskeletal',
  'no_cardiac',
  'no_mental',
  'no_neurological',
  'no_autoimmune',
  'no_liver_gi',
  'no_genitourinary',
] as const;

export const SURGERIES = [
  'hysterectomy',
  'ovaries_removed',
  'c_section',
  'tubal_ligation',
  'myomectomy',
  'endometriosis_surgery',
  'breast_surgery',
  'bariatric_surgery',
  'other',
  'no_surgery',
] as const;

export const FAMILY_RELATIVES = ['mother', 'father', 'sister', 'close_family'] as const;
export const FAMILY_CONDITIONS = [
  'breast_cancer',
  'ovarian_cancer',
  'endometrial_cancer',
  'osteoporosis',
  'hip_fracture',
  'heart_disease',
  'hypertension',
  'diabetes',
  'early_menopause',
  'dementia',
  'other',
] as const;

const yesNoOccasionally = choice(['yes', 'no', 'occasionally']);

export const MEDICAL_HISTORY_TOPICS = ['majorComplaint', 'currentMedications'] as const;

export const medicalHistorySchema = z
  .object({
    majorComplaint: sharedTopics.majorComplaint,
    currentMedications: sharedTopics.currentMedications,
    hormoneTherapy: choice(['never', 'currently_using', 'previously_used']),
    hormonesUsed: text(),
    contraception: choice(['yes', 'no', 'not_needed']),
    havingPeriods: yesNo,
    lastPeriodDate: date,
    cycle: choice(['regular', 'irregular']),
    flow: choice(['normal', 'heavy', 'low']),
    dub: z.boolean().default(false),
    oligomenorrhea: z.boolean().default(false),
    periodsNote: text(),
    menopauseDiagnosed: yesNo,
    menopauseDiagnosedAge: text(50),
    conditions: flags(MEDICAL_CONDITIONS),
    otherConditions: text(),
    surgeries: z
      .array(
        z.object({
          type: z.enum(SURGERIES),
          date,
          year: z.coerce.number().int().min(1900).max(2100).nullable().default(null),
          years: z.array(z.coerce.number().int().min(1900).max(2100).nullable()).max(10).default([]),
        }),
      )
      .max(SURGERIES.length)
      .default([])
      .refine((v) => new Set(v.map((s) => s.type)).size === v.length, 'Each surgery can be listed once')
      .refine(
        (v) => !v.some((s) => s.type === 'no_surgery') || v.length === 1,
        'None cannot be ticked together with a surgery',
      ),
    otherSurgery: text(500),
    familyRelatives: flags(FAMILY_RELATIVES),
    familyConditions: flags(FAMILY_CONDITIONS),
    familyOther: text(500),
    familyHistory: z
      .array(
        z.object({
          relative: z.enum(FAMILY_RELATIVES),
          who: text(100),
          conditions: flags(FAMILY_CONDITIONS),
          other: text(500),
        }),
      )
      .max(FAMILY_RELATIVES.length)
      .default([])
      .refine(
        (v) => new Set(v.map((e) => e.relative)).size === v.length,
        'Each family member can be listed once',
      )
      .openapi({ description: 'Conditions per family member; close_family carries who it is' }),
    utiAntibiotics12m: yesNo,
    painMedication: yesNo,
    moodMedication: yesNo,
    sleepMedication: yesNo,
    weightLossMedication: yesNo,
    hasAllergies: yesNo,
    allergies: text(),
    alcohol: yesNoOccasionally,
    smoking: yesNoOccasionally,
    exercise: yesNoOccasionally,
    followsDiet: yesNo,
    dietName: text(255),
    relationship: flags(['abusive', 'conflicted', 'healthy']),
    relationshipSituation: text(500),
  })
  .superRefine((v, ctx) => {
    const periods = v.havingPeriods === 'yes';
    requireWhen(ctx, periods, v.lastPeriodDate, 'lastPeriodDate', 'Required while having periods');
    requireWhen(ctx, periods, v.cycle, 'cycle', 'Required while having periods');
    requireWhen(ctx, v.hasAllergies === 'yes', v.allergies, 'allergies', 'List the allergies');
    requireWhen(ctx, v.followsDiet === 'yes', v.dietName, 'dietName', 'Name the diet plan');
  })
  .transform((v) => ({
    ...v,
    ...(v.familyHistory.length
      ? {
          familyRelatives: v.familyHistory.map((e) => e.relative),
          familyConditions: [...new Set(v.familyHistory.flatMap((e) => e.conditions))],
          familyOther:
            v.familyHistory
              .map((e) => e.other)
              .filter(Boolean)
              .join('; ') || null,
        }
      : {}),
    ...(v.havingPeriods === 'yes' ? {} : { lastPeriodDate: null, cycle: null, flow: null }),
    ...(v.cycle === 'irregular' ? {} : { dub: false, oligomenorrhea: false }),
    allergies: v.hasAllergies === 'yes' ? v.allergies : null,
    dietName: v.followsDiet === 'yes' ? v.dietName : null,
  }));

export const MRS_ITEMS = {
  somatic: ['hotFlushes', 'heartDiscomfort', 'sleepProblems', 'jointMuscleDiscomfort'],
  psychological: ['depressiveMood', 'irritability', 'anxiety', 'exhaustion'],
  urogenital: ['sexualProblems', 'bladderProblems', 'vaginalDryness'],
} as const;
const mrsScore = z.number().int().min(0).max(4).nullable().default(null);
const allMrsItems = [...MRS_ITEMS.somatic, ...MRS_ITEMS.psychological, ...MRS_ITEMS.urogenital];

export const mrsScaleSchema = z.object({
  date: dateInput,
  ...(Object.fromEntries(allMrsItems.map((k) => [k, mrsScore])) as Record<
    (typeof allMrsItems)[number],
    typeof mrsScore
  >),
});

export const ADDITIONAL_SYMPTOMS = [
  'difficulty_concentrating',
  'word_finding_difficulty',
  'brain_fog',
  'reduced_multitasking',
  'mood_swings',
  'feeling_anxious',
  'feeling_tense',
  'feeling_depressed',
  'low_motivation',
  'feeling_hopeless',
  'not_feeling_yourself',
  'self_harm_thoughts',
  'addictive_behaviour',
  'irritability',
  'panic_attacks',
  'crying_spells',
  'flat_mood',
  'low_self_worth',
  'feeling_bad_about_yourself',
  'loss_of_interest',
  'unhealthy_food_behaviour',
  'lack_of_tolerance',
  'social_withdrawal',
  'accomplishing_less',
  'fatigue',
  'low_libido',
  'migraines',
  'pins_and_needles',
  'night_sweats',
  'dizziness_vertigo',
  'restless_legs',
  'difficulty_sleeping',
  'headaches',
  'tinnitus',
  'hot_flushes',
  'crawling_sensation',
  'internal_tremors',
  'burning_soles',
  'taste_changes',
  'hearing_changes',
  'dry_skin',
  'dry_hair',
  'nail_changes',
  'skin_itching',
  'hair_loss',
  'increased_facial_hair',
  'skin_issues',
  'body_odor_change',
  'weight_gain',
  'constipation',
  'abdominal_pain',
  'diarrhea',
  'bloating',
  'gas',
  'heartburn',
  'weight_loss',
  'belly_fat',
  'food_sugar_cravings',
  'heavier_periods',
  'longer_periods',
  'longer_cycle',
  'irregular_periods',
  'vaginal_itching',
  'frequent_urination',
  'nocturia',
  'painful_urination',
  'lighter_periods',
  'shorter_periods',
  'shorter_cycle',
  'vaginal_dryness',
  'painful_sex',
  'stress_incontinence',
  'recurrent_utis',
  'joint_pains',
  'joint_stiffness',
  'foot_pain',
  'muscle_pains',
  'frozen_shoulder',
  'heel_pain',
  'low_backache',
  'decreased_strength',
  'decreased_stamina',
  'clicking_jaw_tmj',
  'breast_pain',
  'difficulty_breathing',
  'hay_fever',
  'reduced_alcohol_tolerance',
  'dry_mouth',
  'increased_smell',
  'worsening_physical_condition',
  'palpitations',
  'chest_pain',
  'food_intolerances',
  'dry_eyes',
  'burning_mouth',
  'worsening_mental_condition',
  'vision_changes',
  'voice_changes',
  'impact_work',
  'impact_family',
  'impact_activity',
  'marital_conflicts',
  'impact_social',
  'avoiding_intimacy',
  'personal_life_dissatisfaction',
] as const;

export const SYMPTOM_SEVERITIES = [0, 1, 2, 3] as const;

export const additionalSymptomsSchema = z.object({
  symptoms: flags(ADDITIONAL_SYMPTOMS),
  severity: z
    .partialRecord(z.enum(ADDITIONAL_SYMPTOMS), z.coerce.number().int().min(0).max(3))
    .default({})
    .openapi({ description: 'Severity 0–3 of each ticked symptom' }),
  other: text(1000),
});

const scan = z
  .object({
    status: choice(['normal', 'abnormal', 'not_done']),
    year: z.coerce
      .number()
      .int()
      .min(1900)
      .max(2100)
      .nullable()
      .default(null)
      .openapi({ description: 'Year the scan was done' }),
    date,
    abnormalDetails: text(),
  })
  .superRefine((v, ctx) =>
    requireWhen(
      ctx,
      v.status === 'abnormal',
      v.abnormalDetails,
      'abnormalDetails',
      'Describe the abnormality',
    ),
  )
  .transform((v) => ({ ...v, abnormalDetails: v.status === 'abnormal' ? v.abnormalDetails : null }))
  .default({ status: null, year: null, date: null, abnormalDetails: null });

export const imagingResultsSchema = z.object({
  pelvicScan: scan,
  pelvicScanDaysAfterPeriod: text(100),
  dexaScan: scan,
  mammogram: scan,
  breastUltrasound: scan,
  hormonalTrends: flags([
    'levels_increased',
    'levels_decreased',
    'levels_unchanged',
    'improved_stable',
    'improved_then_declined',
    'declined_then_improved',
    'fluctuating',
    'target_achieved',
    'target_not_achieved',
    'above_target',
  ]),
});

export const TREATMENT_PLAN = [
  'start_ert',
  'stop_ert',
  'ert_dose_change',
  'continue_ert',
  'start_trt',
  'stop_trt',
  'trt_dose_change',
  'continue_trt',
  'start_progesterone',
  'stop_progesterone',
  'progesterone_dose_change',
  'continue_progesterone',
  'start_bhrt',
  'stop_bhrt',
  'start_vaginal',
  'stop_vaginal',
  'vaginal_dose_change',
  'continue_vaginal',
  'start_glp1',
  'stop_glp1',
  'glp1_dose_change',
  'continue_glp1',
  'continue_bhrt',
  'stop_therapy',
  'change_formulation',
  'labs_ordered',
  'imaging_ordered',
  'lifestyle_counseling',
  'referred_to_specialist',
] as const;

export const MENOPAUSE_STAGES = [
  'perimenopause',
  'early_menopause',
  'menopause',
  'late_menopause',
  'postmenopause',
  'other_diagnoses',
] as const;

export const DIAGNOSES = [
  'osteopenia',
  'osteoporosis',
  'pcos',
  'pms_pmdd',
  'endometriosis',
  'adenomyosis',
  'ovarian_cyst',
  'aub',
  'dub',
  'uterine_fibroids',
  'endometrial_polyp',
  'cervical_polyp',
  'thickened_endometrium',
  'other',
] as const;

export const MENOPAUSE_TYPES = ['natural', 'surgical', 'induced', 'poi'] as const;

export const COMPLAINTS = [
  'vasomotor',
  'gsm',
  'musculoskeletal_disorder',
  'hsdd',
  'mood',
  'sleep_disorder',
  'cognitive',
  'weight_metabolic',
  'hair_loss',
  'acne',
  'other',
  'no_complaints',
] as const;

export const ERT_PLAN = ['start_ert', 'stop_ert', 'ert_dose_change', 'continue_ert'] as const;
export const TRT_PLAN = ['start_trt', 'stop_trt', 'trt_dose_change', 'continue_trt'] as const;

export const TREATMENT_ADHERENCE = [
  'fully_adherent',
  'partially_adherent',
  'non_adherent',
  'adherence_not_assessed',
] as const;

export const CLINICAL_PROGRESS = [
  'improved',
  'partially_improved',
  'not_improved',
  'stable_after_improvement',
  'deteriorated_after_improvement',
  'deteriorated',
  'fluctuating',
] as const;

const OTHER_TREATMENT_PLAN: readonly string[] = [
  'labs_ordered',
  'imaging_ordered',
  'lifestyle_counseling',
  'referred_to_specialist',
];

export const THERAPY_PLAN = TREATMENT_PLAN.filter((value) => !OTHER_TREATMENT_PLAN.includes(value)) as [
  (typeof TREATMENT_PLAN)[number],
  ...(typeof TREATMENT_PLAN)[number][],
];

const withOther = (picked: string[], other: string | null) => (picked.includes('other') ? other : null);

export const clinicalAssessmentSchema = z
  .object({
    menopauseStage: flags(MENOPAUSE_STAGES),
    menopauseType: flags(MENOPAUSE_TYPES),
    diagnoses: flags(DIAGNOSES),
    diagnosesOther: text(1000),
    complaints: flags(COMPLAINTS),
    complaintsOther: text(1000),
    clinicalStatus: flags([
      ...TREATMENT_ADHERENCE,
      ...CLINICAL_PROGRESS,
      'unchanged_improved',
      'unchanged_not_improved',
      'stable',
      'worsened',
      'no_change',
    ]),
    bloodLevels: flags(['increased', 'not_increased', 'same_no_effect', 'same_increased_results']),
    treatmentPlan: flags(TREATMENT_PLAN),
    plan: text(50000),
  })
  .superRefine((v, ctx) => {
    if (v.complaints.includes('no_complaints') && v.complaints.length > 1)
      ctx.addIssue({ ...required('None cannot be ticked with other complaints'), path: ['complaints'] });
  })
  .transform((v) => ({
    ...v,
    diagnosesOther: withOther(v.diagnoses, v.diagnosesOther),
    complaintsOther: withOther(v.complaints, v.complaintsOther),
  }));

const requiredText = (max: number) => z.string().trim().min(1).max(max);

export const referralSchema = z.object({
  referredTo: requiredText(255),
  specialty: requiredText(255),
  name: z.string().trim().min(1).max(150).optional(),
  dateOfBirth: dateInput,
  date: dateInput,
  referringDoctorName: requiredText(150),
  referringDoctorPhone: requiredText(50),
  referringDoctorAddress: requiredText(500),
  reason: requiredText(5000),
});

export const plansSchema = z.object({
  glpDietPlan: yesNo,
  generalDietPlan: yesNo,
  liverDetox: yesNo,
  skinCareRoutine: yesNo,
  hairCareRoutine: yesNo,
  pcos: yesNo,
});

export const SECTION_SCHEMAS = {
  basic_info: basicInfoSchema,
  follow_up: followUpSchema,
  medical_history: medicalHistorySchema,
  mrs_scale: mrsScaleSchema,
  additional_symptoms: additionalSymptomsSchema,
  imaging_results: imagingResultsSchema,
  clinical_assessment: clinicalAssessmentSchema,
  referral: referralSchema,
  plans: plansSchema,
} satisfies Record<SectionKey, z.ZodType>;

export type SectionData<K extends SectionKey> = z.output<(typeof SECTION_SCHEMAS)[K]>;

export const PATIENT_FIELDS_BY_SECTION: Partial<Record<SectionKey, readonly string[]>> = {
  basic_info: ['name', 'age', 'city', 'country'],
  referral: ['name', 'dateOfBirth'],
};

export function bmiOf(weightKg: number, heightFeet: number) {
  const metres = heightFeet * 0.3048;
  const bmi = Math.round((weightKg / (metres * metres)) * 100) / 100;
  const category =
    bmi < 18.5
      ? 'underweight'
      : bmi < 25
        ? 'normal'
        : bmi < 30
          ? 'overweight'
          : bmi < 35
            ? 'obesity'
            : 'severe_obesity';
  return { bmi, bmiCategory: category };
}

export function mrsScores(data: Record<string, unknown>) {
  const sum = (keys: readonly string[]) => keys.reduce((total, k) => total + (Number(data[k] ?? 0) || 0), 0);
  const somatic = sum(MRS_ITEMS.somatic);
  const psychological = sum(MRS_ITEMS.psychological);
  const urogenital = sum(MRS_ITEMS.urogenital);
  const total = somatic + psychological + urogenital;
  const severity = total <= 4 ? 'none' : total <= 8 ? 'mild' : total <= 16 ? 'moderate' : 'severe';
  return {
    somatic,
    psychological,
    urogenital,
    total,
    percentage: Math.round((total * 10000) / 44) / 100,
    severity,
  };
}
