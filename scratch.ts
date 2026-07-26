import { MacroFactorClient } from './lib/macrofactor/src/lib/api/client';
import 'dotenv/config';

async function test() {
    process.env.FIREBASE_WEB_API_KEY = 'AIzaSyA17Uwy37irVEQSwz6PIyX3wnkHrDBeleA';
    const mf = await MacroFactorClient.login(process.env.MF_EMAIL!, process.env.MF_PASSWORD!);
    const goals = await mf.getGoals();
    console.log(JSON.stringify(goals, null, 2));
}
test().catch(err => {
    console.error(err);
    process.exit(1);
});
