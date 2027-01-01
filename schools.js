/**
 * School configuration registry.
 * To add another school, append a new entry here and place its
 * logo.png and sign.png inside assets/schools/<id>/.
 */
window.SCHOOLS = [
    {
        id: 'fr-idiku',
        shortName: 'FR IDIKU',
        appTitle: 'FR IDIKU RESULT GENERATION APP',
        diocese: 'CATHOLIC DIOCESE OF OGOJA',
        name: 'FR IDIKU MEMORIAL COLLEGE',
        address: 'BUNYIA IRRUAN BOKI',
        reportTitle: 'TERMINAL REPORT',
        headTitle: 'Principal',
        logo: 'assets/schools/fr-idiku/logo.png',
        signature: 'assets/schools/fr-idiku/sign.png',
        theme: {
            primary: '#013469',
            primaryHover: '#024b94',
            accent: '#c0392b'
        },
        defaults: {
            passThreshold: 50,
            weakPassThreshold: 40,
            cumulativeMode: 'equal-3term',
            pdfQuality: 0.85
        },
        domains: {
            affective: ['Punctuality', 'Attendance', 'Neatness', 'Attentiveness', 'Obedience'],
            psychomotor: ['Gaming', 'Sporting', 'Communication', 'Musical Skill', 'Hardwork']
        },
        footer: '© Developed by Corper Paul (07036953951)'
    },
    {
        id: 'icps',
        shortName: 'ICPS',
        appTitle: 'IMMACULATE CONCEPTION RESULT GENERATION APP',
        diocese: 'CATHOLIC DIOCESE OF OGOJA',
        name: 'IMMACULATE CONCEPTION NUR/PRY SCHOOL',
        address: 'BUNYIA IRRUAN BOKI',
        reportTitle: 'TERMINAL REPORT',
        headTitle: 'Head Teacher',
        logo: 'assets/schools/icps/logo.png',
        signature: 'assets/schools/icps/sign.png',
        theme: {
            primary: '#0f5132',
            primaryHover: '#157347',
            accent: '#c0392b'
        },
        defaults: {
            passThreshold: 50,
            weakPassThreshold: 40,
            cumulativeMode: 'equal-3term',
            pdfQuality: 0.85
        },
        domains: {
            affective: ['Punctuality', 'Attendance', 'Neatness', 'Attentiveness', 'Obedience'],
            psychomotor: ['Gaming', 'Sporting', 'Communication', 'Musical Skill', 'Hardwork']
        },
        footer: '© Developed by Corper Paul (07036953951)'
    }
];
