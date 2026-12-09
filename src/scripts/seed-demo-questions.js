import { QUESTION_TYPES } from '#config/constants.js';

const KEYS = ['a', 'b', 'c', 'd'];

/**
 * Builds the demo question bank. `diagrams` is a Map of diagramKey → media
 * reference (empty when local uploads are unavailable). Image-only / text+image
 * variants are included only when the matching diagram exists.
 */

function opt(value, diagrams) {
  if (typeof value === 'string') return { key: '', text: value };
  const image = value.image ? diagrams.get(value.image) : undefined;
  return {
    key: '',
    text: value.text ?? '',
    ...(image ? { image } : {}),
  };
}

function withKeys(options) {
  return options.map((option, index) => ({ ...option, key: KEYS[index] }));
}

function tagsOf(seedKey, tags = []) {
  return [`seed:${seedKey}`, ...tags];
}

function single(seedKey, { stem = '', media = [], options, answer, difficulty, tags }, diagrams) {
  const resolvedMedia = media.map((key) => diagrams.get(key)).filter(Boolean);
  const resolvedOptions = withKeys(options.map((value) => opt(value, diagrams)));
  // Drop image-dependent items when diagrams are unavailable.
  if (media.length && resolvedMedia.length !== media.length) return null;
  if (
    options.some((value) => value?.image) &&
    resolvedOptions.some((o, i) => options[i]?.image && !o.image)
  ) {
    return null;
  }
  return {
    type: QUESTION_TYPES.MCQ_SINGLE,
    stem,
    media: resolvedMedia,
    options: resolvedOptions,
    correctAnswer: KEYS[answer],
    difficulty,
    tags: tagsOf(seedKey, tags),
    seedKey,
  };
}

function multi(seedKey, { stem = '', media = [], options, answers, difficulty, tags }, diagrams) {
  const resolvedMedia = media.map((key) => diagrams.get(key)).filter(Boolean);
  const resolvedOptions = withKeys(options.map((value) => opt(value, diagrams)));
  if (media.length && resolvedMedia.length !== media.length) return null;
  if (
    options.some((value) => value?.image) &&
    resolvedOptions.some((o, i) => options[i]?.image && !o.image)
  ) {
    return null;
  }
  return {
    type: QUESTION_TYPES.MCQ_MULTI,
    stem,
    media: resolvedMedia,
    options: resolvedOptions,
    correctAnswer: answers.map((index) => KEYS[index]),
    difficulty,
    tags: tagsOf(seedKey, tags),
    seedKey,
  };
}

function trueFalse(seedKey, { stem = '', media = [], answer, difficulty, tags }, diagrams) {
  const resolvedMedia = media.map((key) => diagrams.get(key)).filter(Boolean);
  if (media.length && resolvedMedia.length !== media.length) return null;
  return {
    type: QUESTION_TYPES.TRUE_FALSE,
    stem,
    media: resolvedMedia,
    options: [
      { key: 'true', text: 'True' },
      { key: 'false', text: 'False' },
    ],
    correctAnswer: answer,
    difficulty,
    tags: tagsOf(seedKey, tags),
    seedKey,
  };
}

function fill(seedKey, { stem, answers, difficulty, tags }) {
  return {
    type: QUESTION_TYPES.FILL_BLANK,
    stem,
    media: [],
    correctAnswer: answers,
    difficulty,
    tags: tagsOf(seedKey, tags),
    seedKey,
  };
}

/** Subjects are shared; boards are tags. First few use one board, rest add a second. */
export const BOARD_PLAN = {
  MATH: { first: ['CBSE'], rest: ['CBSE', 'ICSE'] },
  SCI: { first: ['CBSE'], rest: ['CBSE', 'STATE'] },
  PHY: { first: ['ISC'], rest: ['ISC', 'CBSE'] },
  CHEM: { first: ['ISC'], rest: ['ISC', 'CBSE'] },
  ENG: { first: ['ICSE'], rest: ['ICSE', 'CBSE'] },
  BIO: { first: ['STATE'], rest: ['STATE', 'CBSE'] },
  CS: { first: ['CBSE'], rest: ['CBSE', 'ICSE'] },
  HIST: { first: ['CBSE'], rest: ['CBSE', 'STATE'] },
  GEO: { first: ['ICSE'], rest: ['ICSE', 'CBSE'] },
};

export function buildQuestionSets(diagrams) {
  const d = diagrams ?? new Map();

  return {
    MATH: {
      author: 'anita.sharma@example.com',
      classes: ['CLASS-9', 'CLASS-10'],
      questions: [
        single(
          'math-pct',
          {
            stem: 'What is 15% of 200?',
            options: ['20', '25', '30', '35'],
            answer: 2,
            difficulty: 'easy',
            tags: ['percentages'],
          },
          d,
        ),
        single(
          'math-triangle-hyp',
          {
            stem: 'In the figure, △ABC is right-angled at C with AC = 5 cm and BC = 12 cm. The length of AB is',
            media: ['right-triangle-abc'],
            options: ['13 cm', '15 cm', '17 cm', '10 cm'],
            answer: 0,
            difficulty: 'medium',
            tags: ['pythagoras', 'geometry'],
          },
          d,
        ),
        single(
          'math-isosceles',
          {
            stem: 'In △ABC, AB = AC and ∠A = 70°. The measure of ∠B is',
            media: ['isosceles-angles'],
            options: ['70°', '55°', '40°', '110°'],
            answer: 1,
            difficulty: 'medium',
            tags: ['triangles'],
          },
          d,
        ),
        single(
          'math-shape-image-only',
          {
            stem: '',
            media: ['option-pentagon'],
            options: [
              { text: 'Triangle' },
              { text: 'Square' },
              { text: 'Pentagon' },
              { text: 'Hexagon' },
            ],
            answer: 2,
            difficulty: 'easy',
            tags: ['polygons', 'visual'],
          },
          d,
        ),
        single(
          'math-pick-shape',
          {
            stem: 'Which of the following figures is a rectangle?',
            options: [
              { text: '', image: 'option-triangle' },
              { text: '', image: 'option-square' },
              { text: '', image: 'option-rectangle' },
              { text: '', image: 'option-circle' },
            ],
            answer: 2,
            difficulty: 'easy',
            tags: ['quadrilaterals', 'visual'],
          },
          d,
        ),
        single(
          'math-bar-chart',
          {
            stem: 'The bar graph shows marks scored in four subjects. Which subject has the highest marks?',
            media: ['bar-chart-marks'],
            options: [
              { text: 'Subject A', image: 'option-triangle' },
              { text: 'Subject B' },
              { text: 'Subject C' },
              { text: 'Subject D', image: 'option-hexagon' },
            ],
            answer: 3,
            difficulty: 'medium',
            tags: ['statistics', 'graphs'],
          },
          d,
        ),
        multi(
          'math-primes',
          {
            stem: 'Which of the following are prime numbers?',
            options: ['2', '9', '11', '15'],
            answers: [0, 2],
            difficulty: 'medium',
            tags: ['primes'],
          },
          d,
        ),
        multi(
          'math-shapes-multi',
          {
            stem: 'Select all figures that are polygons.',
            options: [
              { text: '', image: 'option-triangle' },
              { text: '', image: 'option-circle' },
              { text: '', image: 'option-pentagon' },
              { text: '', image: 'option-hexagon' },
            ],
            answers: [0, 2, 3],
            difficulty: 'medium',
            tags: ['polygons', 'visual'],
          },
          d,
        ),
        trueFalse(
          'math-square-rect',
          {
            stem: 'Every square is also a rectangle.',
            answer: true,
            difficulty: 'easy',
            tags: ['geometry'],
          },
          d,
        ),
        trueFalse(
          'math-number-line-p',
          {
            stem: 'On the number line shown, point P represents the integer 4.',
            media: ['number-line'],
            answer: true,
            difficulty: 'easy',
            tags: ['number-line'],
          },
          d,
        ),
        fill('math-hcf', {
          stem: 'The HCF of 12 and 18 is ____.',
          answers: ['6'],
          difficulty: 'medium',
          tags: ['hcf-lcm'],
        }),
        fill('math-algebra', {
          stem: 'If x + 1/x = 3, then x² + 1/x² = ____.',
          answers: ['7'],
          difficulty: 'hard',
          tags: ['algebra'],
        }),
        single(
          'math-sum-n',
          {
            stem: 'The sum of the first 10 natural numbers is',
            options: ['45', '50', '55', '60'],
            answer: 2,
            difficulty: 'medium',
            tags: ['series'],
          },
          d,
        ),
        single(
          'math-circle-chord',
          {
            stem: 'In the figure, O is the centre of the circle and AB is a chord. The line from O to the midpoint of AB is',
            media: ['circle-chord'],
            options: [
              'parallel to AB',
              'perpendicular to AB',
              'equal to the radius',
              'a tangent at A',
            ],
            answer: 1,
            difficulty: 'hard',
            tags: ['circles'],
          },
          d,
        ),
      ].filter(Boolean),
    },

    SCI: {
      author: 'anita.sharma@example.com',
      classes: ['CLASS-9', 'CLASS-10'],
      questions: [
        single(
          'sci-photosynthesis',
          {
            stem: 'Which gas do plants absorb during photosynthesis?',
            options: ['Oxygen', 'Carbon dioxide', 'Nitrogen', 'Hydrogen'],
            answer: 1,
            difficulty: 'easy',
            tags: ['plants'],
          },
          d,
        ),
        single(
          'sci-plant-cell',
          {
            stem: 'In the plant cell diagram, the structure labelled N is the',
            media: ['plant-cell'],
            options: ['Vacuole', 'Nucleus', 'Cell wall', 'Chloroplast'],
            answer: 1,
            difficulty: 'medium',
            tags: ['cell', 'diagram'],
          },
          d,
        ),
        single(
          'sci-food-chain',
          {
            stem: 'In the food chain shown, the secondary consumer is the',
            media: ['food-chain'],
            options: ['Grass', 'Deer', 'Lion', 'Sun'],
            answer: 2,
            difficulty: 'medium',
            tags: ['ecology'],
          },
          d,
        ),
        single(
          'sci-force-unit',
          {
            stem: 'The SI unit of force is',
            options: ['Joule', 'Watt', 'Newton', 'Pascal'],
            answer: 2,
            difficulty: 'medium',
            tags: ['units'],
          },
          d,
        ),
        multi(
          'sci-metals',
          {
            stem: 'Which of the following are metals?',
            options: ['Sodium', 'Sulphur', 'Iron', 'Carbon'],
            answers: [0, 2],
            difficulty: 'medium',
            tags: ['materials'],
          },
          d,
        ),
        trueFalse(
          'sci-sound-vacuum',
          {
            stem: 'Sound can travel through a vacuum.',
            answer: false,
            difficulty: 'easy',
            tags: ['sound'],
          },
          d,
        ),
        fill('sci-sodium', {
          stem: 'The chemical symbol for sodium is ____.',
          answers: ['Na'],
          difficulty: 'medium',
          tags: ['symbols'],
        }),
        fill('sci-evaporation', {
          stem: 'The process by which a liquid turns to vapour below its boiling point is called ____.',
          answers: ['evaporation'],
          difficulty: 'hard',
          tags: ['states-of-matter'],
        }),
        single(
          'sci-organelle-images',
          {
            stem: 'Which organelle is known as the powerhouse of the cell?',
            options: [
              { text: '', image: 'option-nucleus' },
              { text: '', image: 'option-mito' },
              { text: '', image: 'option-ribosome' },
              { text: '', image: 'option-golgi' },
            ],
            answer: 1,
            difficulty: 'medium',
            tags: ['cell', 'visual'],
          },
          d,
        ),
        single(
          'sci-image-only-cell',
          {
            stem: '',
            media: ['plant-cell'],
            options: [
              { text: 'Animal cell' },
              { text: 'Plant cell' },
              { text: 'Bacterial cell' },
              { text: 'Virus' },
            ],
            answer: 1,
            difficulty: 'easy',
            tags: ['cell', 'visual'],
          },
          d,
        ),
      ].filter(Boolean),
    },

    PHY: {
      author: 'rahul.verma@example.com',
      classes: ['CLASS-11', 'CLASS-12', 'JEE-MAIN'],
      questions: [
        single(
          'phy-dimensions',
          {
            stem: 'The dimensional formula of velocity is',
            options: ['[L T⁻¹]', '[L T⁻²]', '[L² T⁻¹]', '[M L T⁻¹]'],
            answer: 0,
            difficulty: 'easy',
            tags: ['dimensions'],
          },
          d,
        ),
        single(
          'phy-ke',
          {
            stem: 'A body of mass 2 kg moves at 3 m/s. Its kinetic energy is',
            options: ['3 J', '6 J', '9 J', '18 J'],
            answer: 2,
            difficulty: 'medium',
            tags: ['energy'],
          },
          d,
        ),
        single(
          'phy-circuit-current',
          {
            stem: 'In the series circuit shown, if V = 12 V and R = 4 Ω, the current in the circuit is',
            media: ['series-circuit'],
            options: ['2 A', '3 A', '4 A', '48 A'],
            answer: 1,
            difficulty: 'medium',
            tags: ['current-electricity'],
          },
          d,
        ),
        single(
          'phy-lens',
          {
            stem: 'The ray diagram shows a convex lens. Nature of the image I for the object O placed beyond 2F is',
            media: ['convex-lens-rays'],
            options: [
              'virtual and erect',
              'real and inverted',
              'virtual and inverted',
              'real and erect',
            ],
            answer: 1,
            difficulty: 'hard',
            tags: ['optics'],
          },
          d,
        ),
        single(
          'phy-v-t-graph',
          {
            stem: 'In the velocity–time graph, the middle horizontal segment represents',
            media: ['velocity-time'],
            options: ['uniform acceleration', 'uniform velocity', 'uniform retardation', 'rest'],
            answer: 1,
            difficulty: 'medium',
            tags: ['kinematics', 'graphs'],
          },
          d,
        ),
        multi(
          'phy-vectors',
          {
            stem: 'Which of the following are vector quantities?',
            options: ['Displacement', 'Speed', 'Momentum', 'Work'],
            answers: [0, 2],
            difficulty: 'hard',
            tags: ['vectors'],
          },
          d,
        ),
        trueFalse(
          'phy-gravity',
          {
            stem: 'The acceleration due to gravity is the same at the equator and at the poles.',
            answer: false,
            difficulty: 'easy',
            tags: ['gravitation'],
          },
          d,
        ),
        fill('phy-coulomb', {
          stem: 'The SI unit of electric charge is the ____.',
          answers: ['coulomb'],
          difficulty: 'medium',
          tags: ['electrostatics'],
        }),
        fill('phy-focal', {
          stem: 'The focal length of a convex lens of power +2 D is ____ metres.',
          answers: ['0.5', '1/2'],
          difficulty: 'hard',
          tags: ['optics'],
        }),
        single(
          'phy-image-only-circuit',
          {
            stem: '',
            media: ['series-circuit'],
            options: [
              { text: 'Parallel circuit' },
              { text: 'Series circuit' },
              { text: 'Open circuit with two resistors' },
              { text: 'Wheatstone bridge' },
            ],
            answer: 1,
            difficulty: 'easy',
            tags: ['circuits', 'visual'],
          },
          d,
        ),
      ].filter(Boolean),
    },

    CHEM: {
      author: 'rahul.verma@example.com',
      classes: ['CLASS-11', 'CLASS-12', 'JEE-MAIN'],
      questions: [
        single(
          'chem-carbon-z',
          {
            stem: 'The atomic number of carbon is',
            options: ['4', '6', '8', '12'],
            answer: 1,
            difficulty: 'easy',
            tags: ['atomic-structure'],
          },
          d,
        ),
        single(
          'chem-noble',
          {
            stem: 'Which of the following is a noble gas?',
            options: ['Nitrogen', 'Oxygen', 'Argon', 'Chlorine'],
            answer: 2,
            difficulty: 'medium',
            tags: ['periodic-table'],
          },
          d,
        ),
        single(
          'chem-benzene',
          {
            stem: 'The structural formula shown represents',
            media: ['benzene-ring'],
            options: ['Cyclohexane', 'Benzene', 'Hexene', 'Toluene'],
            answer: 1,
            difficulty: 'medium',
            tags: ['organic', 'aromatic'],
          },
          d,
        ),
        single(
          'chem-water-img',
          {
            stem: 'The molecule shown is',
            media: ['water-molecule'],
            options: [
              { text: 'Methane', image: 'option-ch4' },
              { text: 'Water', image: 'option-h2o' },
              { text: 'Carbon dioxide', image: 'option-co2' },
              { text: 'Ammonia', image: 'option-nh3' },
            ],
            answer: 1,
            difficulty: 'easy',
            tags: ['molecules', 'visual'],
          },
          d,
        ),
        single(
          'chem-pick-molecule',
          {
            stem: 'Identify the structure of carbon dioxide.',
            options: [
              { text: '', image: 'option-ch4' },
              { text: '', image: 'option-co2' },
              { text: '', image: 'option-h2o' },
              { text: '', image: 'option-nh3' },
            ],
            answer: 1,
            difficulty: 'medium',
            tags: ['molecules', 'visual'],
          },
          d,
        ),
        multi(
          'chem-acids',
          {
            stem: 'Which of the following are acids?',
            options: ['HCl', 'NaOH', 'H₂SO₄', 'KOH'],
            answers: [0, 2],
            difficulty: 'medium',
            tags: ['acids-bases'],
          },
          d,
        ),
        trueFalse(
          'chem-water-compound',
          {
            stem: 'Water is a compound.',
            answer: true,
            difficulty: 'easy',
            tags: ['matter'],
          },
          d,
        ),
        fill('chem-ph', {
          stem: 'The pH of a neutral solution at 25 °C is ____.',
          answers: ['7'],
          difficulty: 'medium',
          tags: ['ph'],
        }),
        fill('chem-washing-soda', {
          stem: 'Washing soda has the formula Na₂CO₃·____H₂O.',
          answers: ['10'],
          difficulty: 'hard',
          tags: ['salts'],
        }),
        single(
          'chem-image-only-benzene',
          {
            stem: '',
            media: ['benzene-ring'],
            options: ['Alkane', 'Alkene', 'Aromatic hydrocarbon', 'Alcohol'],
            answer: 2,
            difficulty: 'hard',
            tags: ['organic', 'visual'],
          },
          d,
        ),
      ].filter(Boolean),
    },

    ENG: {
      author: 'meera.nair@example.com',
      classes: ['CLASS-9', 'CLASS-10'],
      questions: [
        single(
          'eng-plural',
          {
            stem: "Choose the correct plural of 'child'.",
            options: ['childs', 'childen', 'children', 'childrens'],
            answer: 2,
            difficulty: 'easy',
            tags: ['grammar'],
          },
          d,
        ),
        single(
          'eng-synonym',
          {
            stem: "Pick the synonym of 'brave'.",
            options: ['timid', 'courageous', 'lazy', 'weak'],
            answer: 1,
            difficulty: 'medium',
            tags: ['vocabulary'],
          },
          d,
        ),
        multi(
          'eng-proper-nouns',
          {
            stem: 'Which of the following are proper nouns?',
            options: ['London', 'city', 'Amazon', 'river'],
            answers: [0, 2],
            difficulty: 'medium',
            tags: ['nouns'],
          },
          d,
        ),
        trueFalse(
          'eng-verb',
          {
            stem: 'A verb describes an action or a state.',
            answer: true,
            difficulty: 'easy',
            tags: ['grammar'],
          },
          d,
        ),
        fill('eng-goes', {
          stem: 'She ____ to school every day. (go / goes)',
          answers: ['goes'],
          difficulty: 'medium',
          tags: ['verbs'],
        }),
        fill('eng-written', {
          stem: "The past participle of 'write' is ____.",
          answers: ['written'],
          difficulty: 'hard',
          tags: ['verbs'],
        }),
        single(
          'eng-figure-of-speech',
          {
            stem: '“The classroom was a zoo.” This sentence is an example of',
            options: ['simile', 'metaphor', 'alliteration', 'irony'],
            answer: 1,
            difficulty: 'medium',
            tags: ['literary-devices'],
          },
          d,
        ),
        single(
          'eng-tense',
          {
            stem: 'Identify the tense: “They have finished the project.”',
            options: ['Simple past', 'Present perfect', 'Past perfect', 'Future perfect'],
            answer: 1,
            difficulty: 'medium',
            tags: ['tenses'],
          },
          d,
        ),
      ].filter(Boolean),
    },

    BIO: {
      author: 'meera.nair@example.com',
      classes: ['CLASS-11', 'CLASS-12', 'NEET'],
      questions: [
        single(
          'bio-mito',
          {
            stem: 'Which organelle is known as the powerhouse of the cell?',
            options: ['Nucleus', 'Mitochondria', 'Ribosome', 'Golgi body'],
            answer: 1,
            difficulty: 'easy',
            tags: ['cell'],
          },
          d,
        ),
        single(
          'bio-blood',
          {
            stem: 'Which blood group is called the universal donor?',
            options: ['A', 'B', 'AB', 'O'],
            answer: 3,
            difficulty: 'medium',
            tags: ['blood'],
          },
          d,
        ),
        single(
          'bio-heart',
          {
            stem: 'In the schematic of the heart, vessel A typically carries',
            media: ['human-heart-flow'],
            options: [
              'deoxygenated blood to the lungs',
              'oxygenated blood to the body',
              'lymph only',
              'bile',
            ],
            answer: 0,
            difficulty: 'hard',
            tags: ['circulation', 'diagram'],
          },
          d,
        ),
        single(
          'bio-organelle-pick',
          {
            stem: 'Select the diagram of the Golgi apparatus.',
            options: [
              { text: 'Nucleus', image: 'option-nucleus' },
              { text: 'Mitochondrion', image: 'option-mito' },
              { text: 'Ribosome', image: 'option-ribosome' },
              { text: 'Golgi apparatus', image: 'option-golgi' },
            ],
            answer: 3,
            difficulty: 'medium',
            tags: ['cell', 'visual'],
          },
          d,
        ),
        multi(
          'bio-digestion',
          {
            stem: 'Which of the following organs are involved in digestion?',
            options: ['Liver', 'Lungs', 'Stomach', 'Kidney'],
            answers: [0, 2],
            difficulty: 'hard',
            tags: ['digestion'],
          },
          d,
        ),
        trueFalse(
          'bio-photosynthesis-o2',
          {
            stem: 'Plants release oxygen during photosynthesis.',
            answer: true,
            difficulty: 'easy',
            tags: ['plants'],
          },
          d,
        ),
        fill('bio-gene', {
          stem: 'The basic unit of heredity is the ____.',
          answers: ['gene'],
          difficulty: 'medium',
          tags: ['genetics'],
        }),
        fill('bio-amylase', {
          stem: 'The enzyme in saliva that begins starch digestion is called ____.',
          answers: ['amylase', 'salivary amylase'],
          difficulty: 'hard',
          tags: ['digestion'],
        }),
        single(
          'bio-image-only-mito',
          {
            stem: '',
            media: ['option-mito'],
            options: ['Nucleus', 'Mitochondrion', 'Lysosome', 'Centrosome'],
            answer: 1,
            difficulty: 'medium',
            tags: ['cell', 'visual'],
          },
          d,
        ),
      ].filter(Boolean),
    },

    CS: {
      author: 'vikram.joshi@example.com',
      classes: ['CLASS-11', 'CLASS-12', 'JEE-MAIN'],
      questions: [
        single(
          'cs-binary',
          {
            stem: 'The binary equivalent of decimal 13 is',
            options: ['1101', '1110', '1011', '1001'],
            answer: 0,
            difficulty: 'easy',
            tags: ['number-system'],
          },
          d,
        ),
        single(
          'cs-complexity',
          {
            stem: 'The time complexity of binary search on a sorted array of n elements is',
            options: ['O(n)', 'O(log n)', 'O(n log n)', 'O(1)'],
            answer: 1,
            difficulty: 'medium',
            tags: ['algorithms'],
          },
          d,
        ),
        multi(
          'cs-oop',
          {
            stem: 'Which of the following are pillars of object-oriented programming?',
            options: ['Encapsulation', 'Compilation', 'Inheritance', 'Polymorphism'],
            answers: [0, 2, 3],
            difficulty: 'medium',
            tags: ['oop'],
          },
          d,
        ),
        trueFalse(
          'cs-stack-lifo',
          {
            stem: 'A stack follows the Last-In-First-Out (LIFO) principle.',
            answer: true,
            difficulty: 'easy',
            tags: ['data-structures'],
          },
          d,
        ),
        fill('cs-http', {
          stem: 'HTTP status code ____ means “Not Found”.',
          answers: ['404'],
          difficulty: 'medium',
          tags: ['web'],
        }),
        fill('cs-sql', {
          stem: 'The SQL clause used to filter rows is ____.',
          answers: ['WHERE', 'where'],
          difficulty: 'easy',
          tags: ['databases'],
        }),
        single(
          'cs-python-type',
          {
            stem: 'In Python, the data type of the value `3.14` is',
            options: ['int', 'float', 'str', 'bool'],
            answer: 1,
            difficulty: 'easy',
            tags: ['python'],
          },
          d,
        ),
        single(
          'cs-graph-line',
          {
            stem: 'The graph of y against x shown is best described as',
            media: ['xy-line-graph'],
            options: [
              'a constant function',
              'a linear relation',
              'an exponential curve',
              'a parabola',
            ],
            answer: 1,
            difficulty: 'medium',
            tags: ['graphs'],
          },
          d,
        ),
      ].filter(Boolean),
    },

    HIST: {
      author: 'fatima.khan@example.com',
      classes: ['CLASS-9', 'CLASS-10'],
      questions: [
        single(
          'hist-1857',
          {
            stem: 'The Revolt of 1857 began at',
            options: ['Meerut', 'Delhi', 'Kanpur', 'Lucknow'],
            answer: 0,
            difficulty: 'medium',
            tags: ['modern-india'],
          },
          d,
        ),
        single(
          'hist-ashoka',
          {
            stem: 'Ashoka embraced Buddhism after the',
            options: [
              'Kalinga War',
              'Battle of Plassey',
              'Battle of Panipat',
              'Third Buddhist Council',
            ],
            answer: 0,
            difficulty: 'easy',
            tags: ['ancient-india'],
          },
          d,
        ),
        multi(
          'hist-gandhi',
          {
            stem: 'Which of the following movements were led by Mahatma Gandhi?',
            options: [
              'Non-Cooperation Movement',
              'Quit India Movement',
              'Sepoy Mutiny',
              'Civil Disobedience Movement',
            ],
            answers: [0, 1, 3],
            difficulty: 'hard',
            tags: ['freedom-struggle'],
          },
          d,
        ),
        trueFalse(
          'hist-constitution',
          {
            stem: 'The Constitution of India came into effect on 26 January 1950.',
            answer: true,
            difficulty: 'easy',
            tags: ['civics'],
          },
          d,
        ),
        fill('hist-nehru', {
          stem: 'Independent India’s first Prime Minister was ____.',
          answers: ['Jawaharlal Nehru', 'Nehru'],
          difficulty: 'easy',
          tags: ['modern-india'],
        }),
        fill('hist-dandi', {
          stem: 'Gandhi’s Salt March in 1930 started from Sabarmati Ashram and ended at ____.',
          answers: ['Dandi'],
          difficulty: 'medium',
          tags: ['freedom-struggle'],
        }),
        single(
          'hist-indus',
          {
            stem: 'Which of the following was a major city of the Indus Valley Civilisation?',
            options: ['Pataliputra', 'Harappa', 'Taxila', 'Ujjain'],
            answer: 1,
            difficulty: 'medium',
            tags: ['ancient-india'],
          },
          d,
        ),
      ].filter(Boolean),
    },

    GEO: {
      author: 'fatima.khan@example.com',
      classes: ['CLASS-9', 'CLASS-10', 'CLASS-11'],
      questions: [
        single(
          'geo-tropic',
          {
            stem: 'The Tropic of Cancer passes through which Indian state?',
            options: ['Kerala', 'Rajasthan', 'Punjab', 'Sikkim'],
            answer: 1,
            difficulty: 'medium',
            tags: ['india'],
          },
          d,
        ),
        single(
          'geo-rivers',
          {
            stem: 'On the outline map, river A is most likely the',
            media: ['india-rivers'],
            options: ['Narmada', 'Ganga', 'Kaveri', 'Godavari'],
            answer: 1,
            difficulty: 'hard',
            tags: ['rivers', 'map'],
          },
          d,
        ),
        multi(
          'geo-himalayas',
          {
            stem: 'Which of the following are Himalayan ranges?',
            options: ['Himadri', 'Himachal', 'Shiwalik', 'Aravalli'],
            answers: [0, 1, 2],
            difficulty: 'medium',
            tags: ['physiography'],
          },
          d,
        ),
        trueFalse(
          'geo-equator',
          {
            stem: 'The Equator is an imaginary line that divides the Earth into Northern and Southern Hemispheres.',
            answer: true,
            difficulty: 'easy',
            tags: ['earth'],
          },
          d,
        ),
        fill('geo-capital', {
          stem: 'The capital of India is ____.',
          answers: ['New Delhi', 'Delhi'],
          difficulty: 'easy',
          tags: ['india'],
        }),
        fill('geo-monsoon', {
          stem: 'India receives most of its rainfall from the ____ monsoon.',
          answers: ['south-west', 'southwest', 'south west'],
          difficulty: 'medium',
          tags: ['climate'],
        }),
        single(
          'geo-image-only-map',
          {
            stem: '',
            media: ['india-rivers'],
            options: [
              'Political map of Europe',
              'Outline map of India with rivers',
              'World ocean currents',
              'Soil profile diagram',
            ],
            answer: 1,
            difficulty: 'easy',
            tags: ['map', 'visual'],
          },
          d,
        ),
        single(
          'geo-layers',
          {
            stem: 'The innermost layer of the Earth is the',
            options: ['Crust', 'Mantle', 'Outer core', 'Inner core'],
            answer: 3,
            difficulty: 'medium',
            tags: ['earth'],
          },
          d,
        ),
      ].filter(Boolean),
    },
  };
}
