import { MacroFactorClient } from './lib/macrofactor/src/lib/api/client';
import { GoogleSpreadsheet } from 'google-spreadsheet';
import { JWT } from 'google-auth-library';
import 'dotenv/config';

async function sync() {
    // Inject the public Firebase API Key used by MacroFactor
    process.env.FIREBASE_WEB_API_KEY = 'AIzaSyA17Uwy37irVEQSwz6PIyX3wnkHrDBeleA';

    // 1. Authenticate with MacroFactor
    const mf = await MacroFactorClient.login(process.env.MF_EMAIL!, process.env.MF_PASSWORD!);

    // Fetch today's data natively resolving timezone
    const tz = process.env.TIMEZONE || 'America/Los_Angeles';
    const formatter = new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' });
    const parts = formatter.formatToParts(new Date());
    const ye = parts.find(p => p.type === 'year')?.value;
    const mo = parts.find(p => p.type === 'month')?.value;
    const da = parts.find(p => p.type === 'day')?.value;
    const today = `${ye}-${mo}-${da}`;
    
    const nutritionArray = await mf.getNutrition(today, today);
    const nutrition = nutritionArray.length > 0 ? nutritionArray[0] : null;
    
    const goals = await mf.getGoals();
    
    // Determine today's index in the goals array (0-6, where 0 is Monday) resolving for Pacific Time
    const localDate = new Date(new Date().toLocaleString('en-US', { timeZone: tz }));
    const dayOfWeek = (localDate.getDay() + 6) % 7; 
    const getTarget = (arr: number[]) => Math.round(arr[dayOfWeek] ?? arr[0] ?? 0);
    
    const targetCals = getTarget(goals.calories);
    const targetProt = getTarget(goals.protein);
    const targetCarbs = getTarget(goals.carbs);
    const targetFat = getTarget(goals.fat);

    const entries = await mf.getFoodLog(today);
    const activeEntries = entries.filter(e => !e.deleted);

    // 2. Setup Google Sheets Auth
    const creds = JSON.parse(process.env.GOOGLE_CREDS!);
    const serviceAccountAuth = new JWT({
        email: creds.client_email,
        key: creds.private_key,
        scopes: ['https://www.googleapis.com/auth/spreadsheets'],
    });

    // Load the Sheet ID from environment variables
    const sheetId = process.env.GOOGLE_SHEET_ID;
    if (!sheetId) throw new Error("Missing GOOGLE_SHEET_ID environment variable!");
    const doc = new GoogleSpreadsheet(sheetId, serviceAccountAuth);
    await doc.loadInfo();
    const sheet = doc.sheetsByIndex[0];

    // 3. Actual Daily Macros and Calories from the App
    const rawP = nutrition?.protein ?? 0;
    const rawC = nutrition?.carbs ?? 0;
    const rawF = nutrition?.fat ?? 0;
    const rawCals = nutrition?.calories ?? 0;

    const pIn = Math.round(rawP);
    const cIn = Math.round(rawC);
    const fIn = Math.round(rawF);
    const actualCals = Math.round(rawCals);

    // Calculate exact remaining using the app's floor logic
    const remCals = Math.floor(targetCals - rawCals);
    const remProt = Math.floor(targetProt - rawP);
    const remFat = Math.floor(targetFat - rawF);
    const remCarbs = Math.floor(targetCarbs - rawC);

    // Determine the type of day based on the current day of the week (0 = Sunday)
    let dayType = 'Rest';
    const currentDay = localDate.getDay();
    if (currentDay === 1 || currentDay === 4) dayType = 'Fasting';
    else if (currentDay === 2) dayType = 'Ultimate';
    else if (currentDay === 3 || currentDay === 5 || currentDay === 0) dayType = 'Workout';
    else if (currentDay === 6) dayType = 'Rest';

    // 4. Update Stacked Mobile Dashboard (Rows 1-4)
    const syncTime = new Date().toLocaleTimeString('en-US', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false });
    const headerRows = [
        ['Status', 'Calories', 'Protein', 'Fat', 'Carbs', 'Info'],
        ['Target', targetCals, targetProt, targetFat, targetCarbs, dayType],
        ['Consumed', actualCals, pIn, fIn, cIn, `Sync: ${syncTime}`],
        ['Remaining', remCals, remProt, remFat, remCarbs, 'Calculated Delta']
    ];

    await sheet.loadCells('A1:F4');
    headerRows.forEach((row, r) => {
        row.forEach((val, c) => {
            sheet.getCell(r, c).value = val;
        });
    });
    await sheet.saveUpdatedCells();

    // 5. Update Food Log (Starting at Row 7)
    await sheet.loadCells('A7:F100');
    // Clear old entries
    for (let r = 6; r < 100; r++) {
        for (let c = 0; c < 6; c++) { sheet.getCell(r, c).value = ''; }
    }

    const sortedEntries = activeEntries.sort((a, b) => {
        const timeA = (Number(a.hour) || 0) * 60 + (Number(a.minute) || 0);
        const timeB = (Number(b.hour) || 0) * 60 + (Number(b.minute) || 0);
        return timeA - timeB;
    });

    const logRows = sortedEntries.map(e => {
        const p = Math.round(e.protein());
        const c = Math.round(e.carbs());
        const f = Math.round(e.fat());
        const itemCals = Math.round(e.calories());
        
        let timeStr = 'Unknown Time';
        if (e.hour && e.minute) {
            const h = String(e.hour).padStart(2, '0');
            const m = String(e.minute).padStart(2, '0');
            timeStr = `${h}:${m}`;
        }

        return [
            e.name || 'Unknown Food',
            itemCals,
            p,
            f,
            c,
            timeStr
        ];
    });

    logRows.forEach((row, r) => {
        row.forEach((val, c) => {
            sheet.getCell(6 + r, c).value = val;
        });
    });
    await sheet.saveUpdatedCells();

    console.log('Sync Complete');
}

sync().catch(err => {
    console.error(err);
    process.exit(1);
});