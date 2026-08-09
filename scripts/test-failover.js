const { spawn } = require('child_process');
const axios = require('axios');
const mongoose = require('mongoose');

const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017/llm-gateway';

const User = require('../models/User');
const UsageLog = require('../models/UsageLog');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function run() {
  console.log('Connecting to MongoDB...');
  await mongoose.connect(MONGODB_URI);

  // Ensure a test user exists
  let user = await User.findOne({ apiKey: 'test-key-12345' });
  if (!user) {
    console.log('Seeding test user...');
    user = await User.create({
      name: 'Test User 1',
      apiKey: 'test-key-12345',
      dailyTokenLimit: 50000,
      monthlyTokenLimit: 500000
    });
  }

  // Clear previous logs to verify clean output
  await UsageLog.deleteMany({ userId: user._id });

  console.log('Starting API Gateway with failover configurations...');
  const gatewayProcess = spawn('node', ['server.js'], {
    shell: true,
    env: {
      ...process.env,
      PORT: '3000',
      LLM_PROVIDER: 'openai',
      LLM_API_KEY: 'test-openai-key',
      LLM_BASE_URL: 'http://localhost:3000/mock/invalid-path-to-fail', // forces primary provider to fail
      LLM_MODEL: 'gpt-4o-mini',
      FALLBACK_PROVIDER: 'anthropic',
      FALLBACK_API_KEY: 'test-anthropic-key',
      FALLBACK_BASE_URL: 'http://localhost:3000/mock/anthropic/messages', // points to our new mock Anthropic route
      FALLBACK_MODEL: 'claude-3-5-sonnet-20240620'
    }
  });

  // Pipe process output to console for visibility
  gatewayProcess.stdout.on('data', (data) => {
    console.log(`[Gateway stdout]: ${data.toString().trim()}`);
  });
  gatewayProcess.stderr.on('data', (data) => {
    console.error(`[Gateway stderr]: ${data.toString().trim()}`);
  });
  gatewayProcess.on('error', (err) => {
    console.error('[Gateway spawn error]:', err);
  });
  gatewayProcess.on('exit', (code, signal) => {
    console.log(`[Gateway exited] code: ${code}, signal: ${signal}`);
  });

  // Wait for the gateway server to boot
  await sleep(3000);

  console.log('\nSending OpenAI-formatted completion request to Gateway...');
  try {
    const response = await axios.post('http://localhost:3000/v1/chat/completions', {
      model: 'gpt-4o-mini',
      messages: [
        { role: 'system', content: 'You are a helpful assistant.' },
        { role: 'user', content: 'Test failover routing.' }
      ],
      max_tokens: 100
    }, {
      headers: {
        'x-api-key': 'test-key-12345',
        'Content-Type': 'application/json'
      }
    });

    console.log('\n--- Gateway Response Received ---');
    console.log(`Status Code: ${response.status}`);
    console.log('Response Payload:', JSON.stringify(response.data, null, 2));

    // Wait a brief moment for the async MongoDB logger to execute
    console.log('\nWaiting for asynchronous usage logging to complete...');
    await sleep(2000);

    // Query logs
    const logs = await UsageLog.find({ userId: user._id });
    console.log('\n--- Usage Database Verification ---');
    console.log(`Logs created in MongoDB: ${logs.length}`);
    if (logs.length > 0) {
      const log = logs[0];
      console.log(`Provider logged: ${log.provider}`);
      console.log(`Model logged: ${log.model}`);
      console.log(`Endpoint logged: ${log.endpoint}`);
      console.log(`isFailover flag: ${log.isFailover}`);
      
      if (log.isFailover === true && log.provider === 'anthropic') {
        console.log('\nSUCCESS: Smart failover routed and translated correctly, and marked isFailover: true in DB!');
      } else {
        console.log('\nFAILURE: Log was not correctly updated with failover flags.');
      }
    } else {
      console.log('\nFAILURE: No logs found in MongoDB.');
    }

  } catch (error) {
    console.error('Request failed:', error.response?.data || error.message || error);
  } finally {
    console.log('\nCleaning up processes and database connection...');
    gatewayProcess.kill();
    await mongoose.disconnect();
    console.log('Done!');
  }
}

run();
