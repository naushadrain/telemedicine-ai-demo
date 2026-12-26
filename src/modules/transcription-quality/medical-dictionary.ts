// Phase 2.9.4. Built-in terminology. Entries are annotations for review only.
// The system never replaces a spoken name with a dictionary entry, never maps
// a brand to a generic in the transcript and never infers a dose.
// Operators can add locally verified entries with MEDICAL_DICTIONARY_PATH.
export type TermType =
  | 'MEDICATION'
  | 'DISEASE'
  | 'SYMPTOM'
  | 'INVESTIGATION'
  | 'BODY_PART'
  | 'FOLLOW_UP';
export interface Term {
  canonical: string;
  type: TermType;
  variants: string[];
  /** Generic name for a brand entry. Informational only. */
  generic?: string;
  /** BUILT_IN entries are general references, not a local formulary. */
  source: 'BUILT_IN' | 'CONFIGURED';
  verified: boolean;
}
type Row = [string, TermType, string[], string?];
const rows: Row[] = [
  // Generic medicines with common Nepali spellings.
  [
    'Paracetamol',
    'MEDICATION',
    [
      'paracetamol',
      'पारासिटामोल',
      'प्यारासिटामोल',
      'पारासिटामल',
      'acetaminophen',
    ],
  ],
  ['Ibuprofen', 'MEDICATION', ['ibuprofen', 'आइबुप्रोफेन']],
  ['Amoxicillin', 'MEDICATION', ['amoxicillin', 'amoxycillin', 'एमोक्सिसिलिन']],
  ['Azithromycin', 'MEDICATION', ['azithromycin', 'एजिथ्रोमाइसिन']],
  ['Ciprofloxacin', 'MEDICATION', ['ciprofloxacin', 'सिप्रोफ्लोक्सासिन']],
  ['Metronidazole', 'MEDICATION', ['metronidazole', 'मेट्रोनिडाजोल']],
  ['Cetirizine', 'MEDICATION', ['cetirizine', 'सेटिरिजिन']],
  ['Omeprazole', 'MEDICATION', ['omeprazole', 'ओमेप्राजोल']],
  ['Pantoprazole', 'MEDICATION', ['pantoprazole', 'प्यान्टोप्राजोल']],
  ['Ranitidine', 'MEDICATION', ['ranitidine']],
  ['Metformin', 'MEDICATION', ['metformin', 'मेटफर्मिन']],
  ['Amlodipine', 'MEDICATION', ['amlodipine', 'एम्लोडिपिन']],
  ['Losartan', 'MEDICATION', ['losartan', 'लोसार्टन']],
  ['Atorvastatin', 'MEDICATION', ['atorvastatin']],
  ['Aspirin', 'MEDICATION', ['aspirin', 'एस्पिरिन']],
  ['Salbutamol', 'MEDICATION', ['salbutamol', 'albuterol', 'साल्बुटामोल']],
  ['Prednisolone', 'MEDICATION', ['prednisolone']],
  ['Insulin', 'MEDICATION', ['insulin', 'इन्सुलिन']],
  [
    'Oral rehydration salts',
    'MEDICATION',
    ['ors', 'oral rehydration', 'जीवनजल'],
  ],
  ['Hydroxyzine', 'MEDICATION', ['hydroxyzine']],
  ['Hydralazine', 'MEDICATION', ['hydralazine']],
  ['Furosemide', 'MEDICATION', ['furosemide']],
  ['Celecoxib', 'MEDICATION', ['celecoxib']],
  ['Citalopram', 'MEDICATION', ['citalopram']],
  // Internationally established brand names. Generic shown for review only.
  ['Tylenol', 'MEDICATION', ['tylenol'], 'Paracetamol'],
  ['Panadol', 'MEDICATION', ['panadol'], 'Paracetamol'],
  ['Brufen', 'MEDICATION', ['brufen'], 'Ibuprofen'],
  ['Zyrtec', 'MEDICATION', ['zyrtec'], 'Cetirizine'],
  ['Zantac', 'MEDICATION', ['zantac'], 'Ranitidine'],
  ['Lasix', 'MEDICATION', ['lasix'], 'Furosemide'],
  ['Losec', 'MEDICATION', ['losec'], 'Omeprazole'],
  ['Glucophage', 'MEDICATION', ['glucophage'], 'Metformin'],
  ['Celebrex', 'MEDICATION', ['celebrex'], 'Celecoxib'],
  ['Celexa', 'MEDICATION', ['celexa'], 'Citalopram'],
  // Diseases and conditions.
  ['Diabetes', 'DISEASE', ['diabetes', 'मधुमेह', 'सुगर रोग', 'चिनी रोग']],
  [
    'Hypertension',
    'DISEASE',
    ['hypertension', 'high blood pressure', 'उच्च रक्तचाप'],
  ],
  ['Asthma', 'DISEASE', ['asthma', 'दम']],
  ['Typhoid', 'DISEASE', ['typhoid', 'टाइफाइड']],
  ['Pneumonia', 'DISEASE', ['pneumonia', 'निमोनिया']],
  ['Tuberculosis', 'DISEASE', ['tuberculosis', 'tb', 'क्षयरोग', 'टीबी']],
  ['Gastritis', 'DISEASE', ['gastritis', 'ग्यास्ट्रिक', 'gastric']],
  ['Urinary tract infection', 'DISEASE', ['urinary tract infection', 'uti']],
  ['Dengue', 'DISEASE', ['dengue', 'डेंगु', 'डेङ्गु']],
  ['Thyroid disorder', 'DISEASE', ['thyroid', 'थाइराइड']],
  ['Allergy', 'DISEASE', ['allergy', 'allergic', 'एलर्जी']],
  // Symptoms.
  ['Fever', 'SYMPTOM', ['fever', 'ज्वरो', 'ज्वर', 'बुखार']],
  [
    'Headache',
    'SYMPTOM',
    [
      'headache',
      'सिर दर्द',
      'सिरदर्द',
      'टाउको दुखाइ',
      'टाउको दुख्ने',
      'टाउको दुख्छ',
      'टाउको दुखेको',
      'टाउको दुख्दैन',
    ],
  ],
  [
    'Abdominal pain',
    'SYMPTOM',
    [
      'abdominal pain',
      'stomach pain',
      'पेट दुख्ने',
      'पेट दुख्छ',
      'पेट दुखेको',
      'पेट दुख्दैन',
    ],
  ],
  ['Cough', 'SYMPTOM', ['cough', 'खोकी']],
  ['Cold', 'SYMPTOM', ['runny nose', 'रुघा']],
  [
    'Vomiting',
    'SYMPTOM',
    ['vomiting', 'vomit', 'बान्ता', 'वान्ता', 'उल्टी', 'उल्टी होना'],
  ],
  ['Nausea', 'SYMPTOM', ['nausea', 'वाकवाकी']],
  ['Diarrhoea', 'SYMPTOM', ['diarrhea', 'diarrhoea', 'loose motion', 'पखाला']],
  ['Constipation', 'SYMPTOM', ['constipation', 'कब्जियत']],
  ['Dizziness', 'SYMPTOM', ['dizziness', 'dizzy', 'रिंगटा', 'चक्कर']],
  [
    'Chest pain',
    'SYMPTOM',
    ['chest pain', 'छाती दुख्ने', 'छाती दुख्छ', 'छाती दुख्दैन'],
  ],
  [
    'Shortness of breath',
    'SYMPTOM',
    ['shortness of breath', 'breathlessness', 'सास फेर्न गाह्रो'],
  ],
  ['Rash', 'SYMPTOM', ['rash', 'डाबर']],
  ['Fatigue', 'SYMPTOM', ['fatigue', 'tiredness', 'थकान']],
  [
    'Follow-up',
    'FOLLOW_UP',
    [
      'follow-up',
      'follow up',
      'followup',
      'फेरि आउनु',
      'फलोअप',
      'फलो अप',
      'पुनः जाँच',
      'दोबारा आएं',
    ],
  ],
  [
    'Blood test',
    'INVESTIGATION',
    [
      'blood test',
      'रगत जाँच',
      'रगतको जाँच',
      'रगत परीक्षण',
      'रगतको परीक्षण',
      'खून की जांच',
      'ब्लड टेस्ट',
    ],
  ],
  // Investigations.
  [
    'Complete blood count',
    'INVESTIGATION',
    ['cbc', 'complete blood count', 'सीबीसी', 'सी बी सी'],
  ],
  [
    'Blood sugar',
    'INVESTIGATION',
    ['blood sugar', 'sugar test', 'glucose', 'सुगर जाँच'],
  ],
  ['HbA1c', 'INVESTIGATION', ['hba1c']],
  [
    'Urine test',
    'INVESTIGATION',
    [
      'urine test',
      'urine routine',
      'पिसाब जाँच',
      'पिसाब परीक्षण',
      'पिसाबको जाँच',
      'मूत्र परीक्षण',
      'युरिन टेस्ट',
      'पेशाब की जांच',
    ],
  ],
  ['Liver function test', 'INVESTIGATION', ['liver function test', 'lft']],
  [
    'Kidney function test',
    'INVESTIGATION',
    ['kidney function test', 'kft', 'rft'],
  ],
  ['X-ray', 'INVESTIGATION', ['x-ray', 'xray', 'x ray', 'एक्सरे', 'एक्स रे']],
  [
    'Ultrasound',
    'INVESTIGATION',
    [
      'ultrasound',
      'usg',
      'भिडियो एक्सरे',
      'अल्ट्रासाउन्ड',
      'अल्ट्रासाउंड',
      'अल्ट्रासाउण्ड',
    ],
  ],
  ['ECG', 'INVESTIGATION', ['ecg', 'ekg']],
  [
    'CT scan',
    'INVESTIGATION',
    ['ct scan', 'सीटी स्क्यान', 'सिटी स्क्यान', 'सीटी स्कैन', 'सी टी स्क्यान'],
  ],
  ['MRI', 'INVESTIGATION', ['mri']],
];
export const builtInTerms: Term[] = rows.map(
  ([canonical, type, variants, generic]) => ({
    canonical,
    type,
    variants,
    ...(generic && { generic }),
    source: 'BUILT_IN',
    verified: false,
  }),
);
// Pairs on published look-alike and sound-alike medication name lists.
// Either name is always flagged for verification against the audio.
export const soundAlike: [string, string][] = [
  ['Celebrex', 'Celexa'],
  ['Zantac', 'Zyrtec'],
  ['Hydroxyzine', 'Hydralazine'],
  ['Losec', 'Lasix'],
];
