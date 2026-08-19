import bcrypt from 'bcryptjs';
import { db, run, get, all } from './index.js';
import { randomId } from '../lib/crypto.js';

/**
 * Seeds the staff accounts and the university eligibility catalogue
 * that the Phase 3 matching engine scores candidates against.
 */

const UNIVERSITIES = [
  // United States
  ['Arizona State University', 'USA', 'Tempe', 'MS Computer Science', 7.0, 6.5, 300, 45000, 121, 'Aug, Jan'],
  ['University of Texas at Dallas', 'USA', 'Richardson', 'MS Computer Science', 7.5, 6.5, 305, 42000, 89, 'Aug, Jan'],
  ['Northeastern University', 'USA', 'Boston', 'MS Data Science', 7.2, 6.5, 305, 52000, 54, 'Sep, Jan'],
  ['University of Illinois Chicago', 'USA', 'Chicago', 'MS Data Science', 6.8, 6.5, 295, 38000, 176, 'Aug, Jan'],
  ['Purdue University', 'USA', 'West Lafayette', 'MS Business Analytics', 7.5, 7.0, 310, 48000, 99, 'Aug'],
  ['Stevens Institute of Technology', 'USA', 'Hoboken', 'MS Information Systems', 6.5, 6.5, 290, 41000, 250, 'Sep, Jan'],
  ['University of Southern California', 'USA', 'Los Angeles', 'MS Electrical Engineering', 8.0, 7.0, 315, 61000, 28, 'Aug, Jan'],
  ['Carnegie Mellon University', 'USA', 'Pittsburgh', 'MS Artificial Intelligence', 9.0, 7.5, 325, 65000, 3, 'Aug'],
  ['New York University', 'USA', 'New York', 'MS Cyber Security', 8.2, 7.0, 315, 58000, 38, 'Sep'],
  ['Texas A&M University', 'USA', 'College Station', 'MS Mechanical Engineering', 7.4, 6.5, 305, 40000, 164, 'Aug, Jan'],

  // United Kingdom
  ['University of Manchester', 'UK', 'Manchester', 'MSc Computer Science', 7.5, 6.5, null, 32000, 34, 'Sep'],
  ['University of Glasgow', 'UK', 'Glasgow', 'MSc Data Science', 7.0, 6.5, null, 30000, 76, 'Sep, Jan'],
  ['Coventry University', 'UK', 'Coventry', 'MSc Business Management', 6.0, 6.0, null, 21000, 601, 'Sep, Jan, May'],
  ['University of Birmingham', 'UK', 'Birmingham', 'MSc Business Analytics', 7.2, 6.5, null, 31000, 84, 'Sep'],
  ['Queen Mary University of London', 'UK', 'London', 'MSc Artificial Intelligence', 7.3, 6.5, null, 33000, 145, 'Sep'],
  ['University of Leeds', 'UK', 'Leeds', 'MSc Mechanical Engineering', 7.0, 6.5, null, 29000, 75, 'Sep'],
  ['Northumbria University', 'UK', 'Newcastle', 'MSc Cyber Security', 6.2, 6.0, null, 20000, 701, 'Sep, Jan'],

  // Canada
  ['University of Waterloo', 'CANADA', 'Waterloo', 'MEng Computer Engineering', 7.8, 6.5, null, 34000, 112, 'Sep, Jan'],
  ['Concordia University', 'CANADA', 'Montreal', 'MEng Software Engineering', 7.0, 6.5, null, 26000, 462, 'Sep, Jan'],
  ['University of Windsor', 'CANADA', 'Windsor', 'MSc Computer Science', 6.5, 6.5, null, 22000, 701, 'Sep, Jan, May'],
  ['Dalhousie University', 'CANADA', 'Halifax', 'MSc Data Science', 6.8, 6.5, null, 24000, 308, 'Sep, Jan'],

  // Germany
  ['Technical University of Munich', 'GERMANY', 'Munich', 'MSc Informatics', 8.5, 6.5, null, 3000, 37, 'Oct, Apr'],
  ['RWTH Aachen University', 'GERMANY', 'Aachen', 'MSc Mechanical Engineering', 8.0, 6.5, null, 3500, 106, 'Oct'],
  ['University of Stuttgart', 'GERMANY', 'Stuttgart', 'MSc Electrical Engineering', 7.5, 6.5, null, 3000, 279, 'Oct, Apr'],

  // Australia
  ['University of Melbourne', 'AUSTRALIA', 'Melbourne', 'MS Information Technology', 7.8, 6.5, null, 38000, 13, 'Feb, Jul'],
  ['RMIT University', 'AUSTRALIA', 'Melbourne', 'MS Data Science', 6.5, 6.5, null, 30000, 123, 'Feb, Jul'],
  ['University of Sydney', 'AUSTRALIA', 'Sydney', 'MS Business Analytics', 7.5, 7.0, null, 41000, 18, 'Feb, Aug'],
  ['Deakin University', 'AUSTRALIA', 'Geelong', 'MS Nursing', 6.0, 7.0, null, 28000, 233, 'Mar, Jul'],

  // Ireland / Netherlands
  ['Trinity College Dublin', 'IRELAND', 'Dublin', 'MSc Computer Science', 7.6, 6.5, null, 27000, 81, 'Sep'],
  ['University College Dublin', 'IRELAND', 'Dublin', 'MSc Business Analytics', 7.2, 6.5, null, 26000, 171, 'Sep'],
  ['University of Amsterdam', 'NETHERLANDS', 'Amsterdam', 'MSc Artificial Intelligence', 8.0, 6.5, null, 22000, 53, 'Sep'],
  ['Eindhoven University of Technology', 'NETHERLANDS', 'Eindhoven', 'MSc Data Science', 7.8, 6.5, null, 21000, 124, 'Sep, Feb'],
];

const EXTRA = {
  'Carnegie Mellon University': { minWork: 0, maxGap: 2 },
  'University of Sydney': { minWork: 1, maxGap: 5 },
  'Purdue University': { minWork: 1, maxGap: 3 },
  'Coventry University': { minWork: 0, maxGap: 8 },
  'University of Windsor': { minWork: 0, maxGap: 6 },
};

function seedUniversities() {
  const existing = get('SELECT COUNT(*) AS c FROM universities').c;
  if (existing > 0) {
    console.log(`[seed] universities already present (${existing}), skipping`);
    return;
  }
  for (const [name, country, city, course, minGpa, minIelts, minGre, tuition, ranking, intakes] of UNIVERSITIES) {
    const x = EXTRA[name] || {};
    run(
      `INSERT INTO universities
         (id, name, country, city, course, degree_level, min_gpa, min_ielts, min_gre,
          max_gap_years, min_work_years, tuition_usd, ranking, intake_months)
       VALUES (?, ?, ?, ?, ?, 'masters', ?, ?, ?, ?, ?, ?, ?, ?)`,
      randomId('uni'),
      name,
      country,
      city,
      course,
      minGpa,
      minIelts,
      minGre,
      x.maxGap ?? 4,
      x.minWork ?? 0,
      tuition,
      ranking,
      intakes
    );
  }
  console.log(`[seed] inserted ${UNIVERSITIES.length} universities`);
}

function seedStaff() {
  const staff = [
    ['admin@studyabroad.example.com', 'Priya Admin', 'admin', process.env.SEED_ADMIN_PASSWORD || 'Admin@12345'],
    ['counselor@studyabroad.example.com', 'Ravi Counselor', 'counselor', process.env.SEED_COUNSELOR_PASSWORD || 'Counsel@12345'],
  ];
  for (const [email, name, role, password] of staff) {
    if (get('SELECT id FROM users WHERE email=?', email)) {
      console.log(`[seed] staff ${email} exists, skipping`);
      continue;
    }
    run(
      `INSERT INTO users (id, email, full_name, role, auth_provider, password_hash)
       VALUES (?, ?, ?, ?, 'local', ?)`,
      randomId('usr'),
      email,
      name,
      role,
      bcrypt.hashSync(password, 12)
    );
    console.log(`[seed] created ${role}: ${email} / ${password}`);
  }
}

seedUniversities();
seedStaff();
console.log(`[seed] done. ${all('SELECT id FROM universities').length} universities in catalogue.`);
db.close();
