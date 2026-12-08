'use strict';
/**
 * القالب الافتراضي لاستبيان رضا الموظفين.
 * المفاتيح (key) ثابتة وتعتمد عليها التحليلات — يمكن تعديل النصوص من لوحة التحكم دون كسر التحليل.
 *
 * settings.category:
 *   suggestion → يُحتسب ضمن "المقترحات"
 *   problem    → يُحتسب ضمن "المشكلات والتحديات"
 *   comment    → ملاحظة عامة
 * settings.analytics: مفاتيح ذات معنى خاص في لوحة التحكم.
 */

const SCALES = {
  satisfaction: ['غير راضٍ تماماً', 'غير راضٍ', 'محايد', 'راضٍ', 'راضٍ جداً'],
  agreement: ['لا أوافق بشدة', 'لا أوافق', 'محايد', 'أوافق', 'أوافق بشدة'],
  quality: ['ضعيف جداً', 'ضعيف', 'مقبول', 'جيد', 'ممتاز'],
  frequency: ['أبداً', 'نادراً', 'أحياناً', 'غالباً', 'دائماً'],
  likelihood: ['بالتأكيد لا', 'غالباً لا', 'غير متأكد', 'غالباً نعم', 'بالتأكيد نعم'],
};

const opt = (value, label, extra = {}) => ({ value, label, ...extra });
const rating = (key, text, scale, extra = {}) => ({ key, text, type: 'rating', scale, is_required: 1, ...extra });
const area = (key, text, extra = {}) => ({ key, text, type: 'textarea', is_required: 0, ...extra });

const SECTIONS = [
  {
    key: 'profile',
    title: 'البيانات الوظيفية',
    description: 'الحد الأدنى من البيانات اللازمة لتحليل النتائج حسب الأقسام والفروع.',
    icon: 'id',
    questions: [
      { key: 'profile_job_title', text: 'المسمى الوظيفي', type: 'profile', is_required: 1, settings: { field: 'job_title' } },
      { key: 'profile_department', text: 'القسم أو الفرع', type: 'profile', is_required: 1, settings: { field: 'department' } },
      {
        key: 'profile_tenure', text: 'مدة العمل في الشركة', type: 'single', is_required: 1,
        settings: { field: 'tenure' },
        options: [
          opt('lt1', 'أقل من سنة'), opt('1to3', 'من سنة إلى 3 سنوات'), opt('3to5', 'من 3 إلى 5 سنوات'),
          opt('5to10', 'من 5 إلى 10 سنوات'), opt('gt10', 'أكثر من 10 سنوات'),
        ],
      },
    ],
  },
  {
    key: 'satisfaction',
    title: 'الرضا الوظيفي',
    description: 'قيّم كل عبارة من 1 (غير راضٍ تماماً) إلى 5 (راضٍ جداً).',
    icon: 'smile',
    questions: [
      rating('js_overall', 'ما مدى رضاك العام عن العمل في الشركة؟', 'satisfaction'),
      rating('js_tasks', 'ما مدى رضاك عن طبيعة المهام والمسؤوليات؟', 'satisfaction'),
      rating('js_hours', 'ما مدى رضاك عن ساعات وأوقات العمل؟', 'satisfaction'),
      rating('js_salary', 'ما مدى رضاك عن الراتب والمزايا الوظيفية؟', 'satisfaction'),
      rating('js_appreciation', 'هل تشعر بأن جهودك تحظى بالتقدير؟', 'agreement'),
      rating('js_stability', 'هل تشعر بالاستقرار الوظيفي؟', 'agreement'),
      rating('js_growth', 'هل ترى أن فرص التطوير والترقي متاحة؟', 'agreement'),
      rating('js_motivation', 'هل تشعر بالحماس والرغبة في الاستمرار بالعمل في الشركة؟', 'agreement'),
      area('js_change', 'ما أهم شيء تتمنى أن يتغير في بيئة عملك حتى تصبح أكثر رضا؟', { settings: { category: 'suggestion' } }),
    ],
  },
  {
    key: 'relations',
    title: 'العلاقات والتعاون بين الموظفين',
    description: 'رأيك في روح الفريق والتعاون. الترشيحات هنا مؤشرات تقدير إيجابية فقط.',
    icon: 'users',
    questions: [
      rating('rel_cooperation', 'كيف تقيّم مستوى التعاون بين موظفي الشركة؟', 'quality'),
      rating('rel_help', 'هل تشعر بأن زملاءك مستعدون لمساعدتك عند الحاجة؟', 'agreement'),
      rating('rel_respect', 'هل تسود روح الاحترام والتفاهم بين الموظفين؟', 'agreement'),
      rating('rel_comm_difficulty', 'هل توجد صعوبات في التواصل مع بعض الزملاء؟', 'frequency', {
        reverse_scored: 1, help_text: 'كلما زاد التكرار انخفض مؤشر التعاون في التحليل.',
      }),
      rating('rel_team_spirit', 'هل تشعر بأن فريق العمل يعمل بروح الفريق الواحد؟', 'agreement'),
      {
        key: 'nominee_cooperative', type: 'employee', is_required: 0,
        text: 'من هو الزميل الذي تعتبره الأكثر تفهماً وتعاوناً مع جميع الموظفين؟',
        help_text: 'اختر زميلاً واحداً، أو "أفضل عدم الإجابة".',
        settings: { analytics: 'nomination', nomination_label: 'الأكثر تفهماً وتعاوناً' },
      },
      area('nominee_cooperative_reason', 'لماذا اخترت هذا الزميل؟ (اختياري)', {
        show_if: { question: 'nominee_cooperative', op: 'selected_employee' },
        settings: { analytics: 'nomination_reason', for: 'nominee_cooperative' },
      }),
      {
        key: 'nominee_leader', type: 'employee', is_required: 0,
        text: 'من الزميل الذي ترى أنه يمتلك مهارات قيادية ويساهم في تحسين أجواء العمل؟',
        help_text: 'اختر زميلاً واحداً، أو "أفضل عدم الإجابة".',
        settings: { analytics: 'nomination', nomination_label: 'مهارات قيادية وتحسين الأجواء' },
      },
      area('nominee_leader_reason', 'ما الذي يميّز هذا الزميل؟ (اختياري)', {
        show_if: { question: 'nominee_leader', op: 'selected_employee' },
        settings: { analytics: 'nomination_reason', for: 'nominee_leader' },
      }),
    ],
  },
  {
    key: 'environment',
    title: 'بيئة العمل وطبيعة المهام',
    description: 'قيّم كل جانب من 1 (ضعيف جداً) إلى 5 (ممتاز).',
    icon: 'building',
    questions: [
      rating('env_clarity', 'وضوح المهام والمسؤوليات', 'quality'),
      rating('env_workload', 'مناسبة حجم العمل للوقت المتاح', 'quality'),
      rating('env_tools', 'توفر الأدوات والمستلزمات اللازمة للعمل', 'quality'),
      rating('env_place', 'مناسبة مكان العمل من حيث الراحة والتنظيم', 'quality'),
      rating('env_focus', 'مستوى الهدوء والتركيز أثناء العمل', 'quality'),
      rating('env_supervisor', 'سهولة التواصل مع المسؤول المباشر', 'quality'),
      rating('env_fairness', 'عدالة توزيع المهام بين الموظفين', 'quality'),
      rating('env_procedures', 'وضوح التعليمات والإجراءات', 'quality'),
      rating('env_problem_speed', 'سرعة معالجة المشكلات الإدارية', 'quality'),
      rating('env_support', 'مدى توفر الدعم عند مواجهة مشكلة في العمل', 'quality'),
      rating('env_stress', 'هل تواجه ضغطاً وظيفياً بشكل متكرر؟', 'frequency', {
        reverse_scored: 1, help_text: 'كلما زاد التكرار انخفض مؤشر بيئة العمل في التحليل.',
      }),
      area('env_productivity', 'ما أكثر الأمور التي تؤثر على إنتاجيتك؟', { settings: { category: 'problem' } }),
      area('env_procedures_improve', 'هل توجد مهام أو إجراءات ترى أنها تحتاج إلى تطوير؟', { settings: { category: 'suggestion' } }),
      area('env_admin_action', 'ما الشيء الذي يمكن للإدارة القيام به لتحسين بيئة العمل؟', { settings: { category: 'suggestion' } }),
    ],
  },
  {
    key: 'challenges',
    title: 'الصعوبات والتحديات',
    description: 'ساعدنا على فهم ما يعيق عملك. كن صريحاً؛ الهدف هو المعالجة.',
    icon: 'alert',
    questions: [
      area('ch_main', 'ما أبرز الصعوبات التي تواجهك أثناء أداء عملك؟', { settings: { category: 'problem' } }),
      area('ch_recurring', 'ما أكثر مشكلة تتكرر معك خلال العمل؟', { settings: { category: 'problem' } }),
      rating('ch_systems', 'هل تواجه صعوبات في التعامل مع الأنظمة أو الإجراءات؟', 'frequency', { reverse_scored: 1 }),
      rating('ch_coordination', 'هل تواجه صعوبة في التواصل أو التنسيق مع الأقسام الأخرى؟', 'frequency', { reverse_scored: 1 }),
      rating('ch_workload_fit', 'هل تشعر أن حجم العمل مناسب لإمكاناتك؟', 'agreement'),
      area('ch_support_needed', 'ما الدعم الذي تحتاج إليه من الإدارة لتجاوز الصعوبات؟', { settings: { category: 'suggestion' } }),
      {
        key: 'problem_categories', type: 'multi', is_required: 0,
        text: 'ما تصنيف المشكلات التي تواجهها؟ (يمكن اختيار أكثر من خيار)',
        settings: { analytics: 'problem_categories' },
        options: [
          opt('admin', 'مشكلات إدارية'), opt('tech', 'مشكلات تقنية'), opt('workload', 'ضغط العمل'),
          opt('resources', 'نقص الإمكانات'), opt('communication', 'مشكلات التواصل'),
          opt('tasks', 'مشكلات تتعلق بطبيعة المهام'), opt('other', 'مشكلات أخرى'),
          opt('none', 'لا أواجه مشكلات تذكر', { exclusive: true }),
        ],
      },
      area('problem_categories_other', 'وضّح المشكلات الأخرى', {
        show_if: { question: 'problem_categories', op: 'includes', value: 'other' },
        settings: { category: 'problem' },
      }),
    ],
  },
  {
    key: 'food',
    title: 'التغذية والوجبات',
    description: 'رأيك يساعد الإدارة على اختيار أفضل نظام للوجبات اليومية.',
    icon: 'food',
    questions: [
      {
        key: 'food_choice', type: 'single', is_required: 1,
        text: 'ما الخيار الذي تفضله لتنظيم خدمة التغذية والوجبات اليومية للموظفين؟',
        settings: { analytics: 'food_choice', layout: 'cards' },
        options: [
          opt('current', 'الاستمرار على النظام الحالي', { description: 'دون أي تغيير على الترتيب القائم.', icon: 'check' }),
          opt('restaurant', 'التعاقد مع مطعم خارجي', { description: 'مطعم يوفّر الوجبات بشكل يومي.', icon: 'store' }),
          opt('kitchen', 'مطبخ داخلي أو جهة متخصصة', { description: 'إعداد الوجبات خصيصاً للعمل.', icon: 'chef' }),
          opt('allowance', 'بدل تغذية شهري', { description: 'مبلغ يضاف إلى الراتب بدلاً من الوجبات.', icon: 'wallet' }),
          opt('menu', 'وجبات حسب اختيار الموظف', { description: 'الاختيار من قائمة محددة مسبقاً.', icon: 'list' }),
          opt('other', 'اقتراح آخر', { description: 'اكتب مقترحك الخاص.', icon: 'idea' }),
        ],
      },
      area('food_choice_other', 'ما مقترحك لتنظيم خدمة التغذية؟', {
        is_required: 1,
        show_if: { question: 'food_choice', op: 'eq', value: 'other' },
        settings: { category: 'suggestion', analytics: 'food_note' },
      }),
      area('food_choice_reason', 'لماذا تفضّل هذا الخيار؟', {
        show_if: { question: 'food_choice', op: 'answered' },
        settings: { analytics: 'food_note' },
      }),
      rating('food_quality', 'ما مدى رضاك عن جودة الوجبات الحالية؟', 'satisfaction', { settings: { analytics: 'food_rating' } }),
      rating('food_quantity', 'هل كمية الطعام مناسبة؟', 'satisfaction', { settings: { analytics: 'food_rating' } }),
      rating('food_timing', 'هل توقيت تقديم الوجبات مناسب؟', 'satisfaction', { settings: { analytics: 'food_rating' } }),
      rating('food_variety', 'هل تنوع الوجبات يلبي احتياجاتك؟', 'satisfaction', { settings: { analytics: 'food_rating' } }),
      {
        key: 'food_meals_count', type: 'single', is_required: 0,
        text: 'هل تفضل وجبة واحدة أم أكثر خلال يوم العمل؟',
        options: [opt('one', 'وجبة واحدة'), opt('two', 'وجبتان'), opt('more', 'أكثر من وجبتين'), opt('none', 'لا أحتاج وجبات')],
      },
      area('food_suggestions', 'هل لديك اقتراحات لتحسين خدمة التغذية؟', { settings: { category: 'suggestion', analytics: 'food_note' } }),
    ],
  },
  {
    key: 'management',
    title: 'الإدارة والتواصل',
    description: 'قيّم كل عبارة من 1 (لا أوافق بشدة) إلى 5 (أوافق بشدة).',
    icon: 'message',
    questions: [
      rating('mg_listening', 'أشعر بأن الإدارة تستمع إلى ملاحظات الموظفين.', 'agreement'),
      rating('mg_fairness', 'يتم التعامل مع الموظفين بعدالة واحترام.', 'agreement'),
      rating('mg_clarity', 'التعليمات الإدارية واضحة.', 'agreement'),
      rating('mg_informed', 'يتم إبلاغ الموظفين بالتغييرات التي تؤثر على عملهم.', 'agreement'),
      rating('mg_access', 'أستطيع إيصال مشكلتي إلى الإدارة بسهولة.', 'agreement'),
      rating('mg_support', 'أحصل على الدعم اللازم عند الحاجة.', 'agreement'),
      rating('mg_style', 'ما مدى رضاك عن أسلوب التواصل الإداري؟', 'satisfaction'),
    ],
  },
  {
    key: 'development',
    title: 'التطوير والتطلعات المهنية',
    description: 'ما الذي يساعدك على النمو مهنياً داخل الشركة؟',
    icon: 'growth',
    questions: [
      {
        key: 'dev_training_wish', type: 'single', is_required: 1, text: 'هل ترغب في الحصول على دورات تدريبية؟',
        options: [opt('yes', 'نعم'), opt('maybe', 'ربما، حسب المجال'), opt('no', 'لا في الوقت الحالي')],
      },
      {
        key: 'training_areas', type: 'multi', is_required: 0,
        text: 'ما المجالات التي ترغب في تطوير مهاراتك فيها؟',
        show_if: { question: 'dev_training_wish', op: 'in', value: ['yes', 'maybe'] },
        settings: { analytics: 'training_areas' },
        options: [
          opt('customer_service', 'خدمة العملاء'), opt('exchange', 'الصرافة والتحويلات'),
          opt('accounting', 'المحاسبة والإدارة المالية'), opt('systems', 'استخدام الأنظمة التقنية'),
          opt('communication', 'مهارات التواصل'), opt('leadership', 'الإدارة والقيادة'),
          opt('security', 'الأمن والسلامة'), opt('other', 'مجالات أخرى'),
        ],
      },
      area('training_areas_other', 'ما المجالات الأخرى؟', {
        show_if: { question: 'training_areas', op: 'includes', value: 'other' },
      }),
      {
        key: 'dev_responsibilities', type: 'single', is_required: 0, text: 'هل ترغب في اكتساب مسؤوليات جديدة؟',
        options: [opt('yes', 'نعم'), opt('maybe', 'ربما'), opt('no', 'لا')],
      },
      rating('dev_opportunities', 'هل ترى فرصاً كافية للتطور الوظيفي؟', 'agreement'),
      { key: 'dev_skill', type: 'text', is_required: 0, text: 'ما المهارة التي تعتقد أنها ستساعدك على أداء عملك بصورة أفضل؟' },
    ],
  },
  {
    key: 'general',
    title: 'التقييم العام والمقترحات',
    description: 'مساحتك للتعبير بحرية. كل مقترح يُقرأ ويؤخذ بعين الاعتبار.',
    icon: 'star',
    questions: [
      area('gen_like', 'ما أكثر شيء يعجبك في العمل بالشركة؟', { settings: { category: 'strength' } }),
      area('gen_improve', 'ما أهم شيء يحتاج إلى تحسين؟', { settings: { category: 'problem' } }),
      area('gen_change_one', 'لو أتيحت لك فرصة تغيير إجراء واحد في الشركة، فما هو؟', { settings: { category: 'suggestion' } }),
      area('gen_suggestion', 'ما المقترح الذي تعتقد أنه سيزيد من رضا الموظفين؟', { settings: { category: 'suggestion' } }),
      rating('gen_recommend', 'هل تنصح الآخرين بالعمل في الشركة؟', 'likelihood'),
      area('gen_message', 'ما الرسالة التي تود توجيهها للإدارة؟', { settings: { category: 'comment' } }),
      area('gen_notes', 'ملاحظات واقتراحات إضافية', { settings: { category: 'suggestion', size: 'large' } }),
    ],
  },
];

module.exports = { SCALES, SECTIONS };
