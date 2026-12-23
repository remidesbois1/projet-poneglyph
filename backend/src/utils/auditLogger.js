const { supabaseAdmin } = require('../config/supabaseClient');
const { logger } = require('./logger');

const logBubbleHistory = async (bubbleId, userId, action, oldData, newData, comment = null) => {
    try {
        const { error } = await supabaseAdmin
            .from('bubble_history')
            .insert({
                bubble_id: bubbleId,
                user_id: userId,
                action,
                old_data: oldData,
                new_data: newData,
                comment
            });

        if (error) throw error;
    } catch (error) {
        // The mutation is already committed: a lost history line must not turn it into a failure.
        logger.error('bubble_history_write_failed', { bubble_id: bubbleId, action, error_code: error?.code || error?.name });
    }
};

module.exports = { logBubbleHistory };
