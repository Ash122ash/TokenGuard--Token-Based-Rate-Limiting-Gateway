const axios = require('axios');
const User = require('../models/User');
const UsageLog = require('../models/UsageLog');

// Check if user has exceeded their daily/monthly token budget
const checkBudget = (user) => {
  const now = new Date();
  
  // Reset daily tokens if it's a new day
  if (user.lastRequestDate.getUTCDate() !== now.getUTCDate() || 
      user.lastRequestDate.getUTCMonth() !== now.getUTCMonth() || 
      user.lastRequestDate.getUTCFullYear() !== now.getUTCFullYear()) {
    user.tokensUsedToday = 0;
  }
  
  // Reset monthly tokens if it's a new month
  if (user.lastRequestDate.getUTCMonth() !== now.getUTCMonth() || 
      user.lastRequestDate.getUTCFullYear() !== now.getUTCFullYear()) {
    user.tokensUsedMonth = 0;
  }
  
  user.lastRequestDate = now;

  if (user.tokensUsedToday >= user.dailyTokenLimit) {
    return { allowed: false, reason: 'Daily token limit exceeded' };
  }
  
  if (user.tokensUsedMonth >= user.monthlyTokenLimit) {
    return { allowed: false, reason: 'Monthly token limit exceeded' };
  }

  return { allowed: true };
};

// Helper to translate OpenAI payload format to Anthropic format
const translateRequestToAnthropic = (openaiPayload, defaultModel) => {
  const model = openaiPayload.model || defaultModel;
  let systemPrompt = '';
  const messages = [];

  if (Array.isArray(openaiPayload.messages)) {
    for (const msg of openaiPayload.messages) {
      if (msg.role === 'system') {
        systemPrompt = msg.content;
      } else {
        messages.push({
          role: msg.role === 'assistant' ? 'assistant' : 'user',
          content: msg.content
        });
      }
    }
  }

  const anthropicPayload = {
    model: model,
    messages: messages,
    max_tokens: openaiPayload.max_tokens || 1024
  };

  if (systemPrompt) {
    anthropicPayload.system = systemPrompt;
  }

  if (typeof openaiPayload.temperature === 'number') {
    anthropicPayload.temperature = openaiPayload.temperature;
  }

  return anthropicPayload;
};

// Helper to translate Anthropic response to OpenAI format
const translateResponseToOpenAI = (anthropicData, requestModel) => {
  const textContent = (anthropicData.content && anthropicData.content[0] && anthropicData.content[0].text)
    ? anthropicData.content[0].text
    : '';

  const promptTokens = (anthropicData.usage && anthropicData.usage.input_tokens) || 0;
  const completionTokens = (anthropicData.usage && anthropicData.usage.output_tokens) || 0;
  const totalTokens = promptTokens + completionTokens;

  return {
    id: anthropicData.id || `chatcmpl-${Math.random().toString(36).substring(7)}`,
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: requestModel || anthropicData.model || 'gpt-4o-mini',
    choices: [{
      index: 0,
      message: {
        role: 'assistant',
        content: textContent
      },
      finish_reason: anthropicData.stop_reason === 'end_turn' ? 'stop' : (anthropicData.stop_reason || 'stop')
    }],
    usage: {
      prompt_tokens: promptTokens,
      completion_tokens: completionTokens,
      total_tokens: totalTokens
    }
  };
};

// Helper function to execute request for a specific provider
const executeRequest = async (provider, apiKey, baseUrl, model, payload) => {
  let headers = {
    'Content-Type': 'application/json'
  };
  
  let finalPayload = { ...payload };
  let isTranslated = false;
  
  if (provider === 'openai') {
    headers['Authorization'] = `Bearer ${apiKey}`;
    if (!finalPayload.model) finalPayload.model = model;
  } else if (provider === 'anthropic') {
    headers['x-api-key'] = apiKey;
    headers['anthropic-version'] = '2023-06-01';
    finalPayload = translateRequestToAnthropic(payload, model);
    isTranslated = true;
  }

  const response = await axios.post(baseUrl, finalPayload, { headers });
  let responseData = response.data;
  
  if (isTranslated && provider === 'anthropic') {
    responseData = translateResponseToOpenAI(responseData, payload.model || model);
  }
  
  const tokens = {
    promptTokens: responseData.usage?.prompt_tokens || 0,
    completionTokens: responseData.usage?.completion_tokens || 0,
    totalTokens: responseData.usage?.total_tokens || 0
  };

  return { data: responseData, tokens };
};

// Async function to log usage to MongoDB without blocking response
const logUsageAsync = (user, tokens, providerDetails, isFailover = false) => {
  setImmediate(async () => {
    try {
      // 1. Update User token counts atomically
      await User.findByIdAndUpdate(user._id, {
        $inc: {
          tokensUsedToday: tokens.totalTokens,
          tokensUsedMonth: tokens.totalTokens
        },
        $set: {
          lastRequestDate: new Date()
        }
      });

      // 2. Create Usage Log
      await UsageLog.create({
        userId: user._id,
        promptTokens: tokens.promptTokens,
        completionTokens: tokens.completionTokens,
        totalTokens: tokens.totalTokens,
        model: providerDetails.model,
        provider: providerDetails.provider,
        endpoint: providerDetails.endpoint,
        isFailover: isFailover
      });
      
    } catch (error) {
      console.error('Error logging usage asynchronously:', error);
    }
  });
};

const proxyRequest = async (req, res) => {
  const user = req.user;
  
  // Check budget before making request
  const budgetCheck = checkBudget(user);
  if (!budgetCheck.allowed) {
    return res.status(429).json({ error: budgetCheck.reason });
  }

  const primaryProvider = process.env.LLM_PROVIDER || 'openai';
  const primaryApiKey = process.env.LLM_API_KEY;
  const primaryBaseUrl = process.env.LLM_BASE_URL;
  const primaryModel = process.env.LLM_MODEL;

  try {
    // Attempt Primary Provider
    const { data, tokens } = await executeRequest(
      primaryProvider,
      primaryApiKey,
      primaryBaseUrl,
      primaryModel,
      req.body
    );

    // Log usage asynchronously
    logUsageAsync(user, tokens, {
      model: req.body.model || primaryModel,
      provider: primaryProvider,
      endpoint: primaryBaseUrl
    }, false);

    return res.status(200).json(data);

  } catch (primaryError) {
    console.warn(`Primary LLM Provider (${primaryProvider}) failed:`, primaryError.response?.data || primaryError.message);

    const fallbackProvider = process.env.FALLBACK_PROVIDER;
    const fallbackApiKey = process.env.FALLBACK_API_KEY;
    const fallbackBaseUrl = process.env.FALLBACK_BASE_URL;
    const fallbackModel = process.env.FALLBACK_MODEL;

    // Check if fallback is configured
    if (fallbackProvider && fallbackApiKey && fallbackBaseUrl && fallbackModel) {
      console.log(`Triggering failover to secondary provider (${fallbackProvider})...`);
      try {
        const { data, tokens } = await executeRequest(
          fallbackProvider,
          fallbackApiKey,
          fallbackBaseUrl,
          fallbackModel,
          req.body
        );

        // Log usage asynchronously with isFailover = true
        logUsageAsync(user, tokens, {
          model: req.body.model || fallbackModel,
          provider: fallbackProvider,
          endpoint: fallbackBaseUrl
        }, true);

        return res.status(200).json(data);
      } catch (fallbackError) {
        console.error(`Fallback LLM Provider (${fallbackProvider}) also failed:`, fallbackError.response?.data || fallbackError.message);
        const status = fallbackError.response?.status || 500;
        const message = fallbackError.response?.data || { error: 'Failed to communicate with fallback LLM provider' };
        return res.status(status).json(message);
      }
    }

    // No fallback configured, return primary error
    const status = primaryError.response?.status || 500;
    const message = primaryError.response?.data || { error: 'Failed to communicate with LLM provider' };
    return res.status(status).json(message);
  }
};

module.exports = {
  proxyRequest
};
